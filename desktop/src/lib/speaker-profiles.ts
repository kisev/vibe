import * as pathApi from '@tauri-apps/api/path'
import * as fs from '@tauri-apps/plugin-fs'

/**
 * Local voice profiles: one versioned JSON file in the app config directory.
 *
 * Each profile carries a name and the embeddings computed for it (one per
 * recording heard). Embeddings are base64-encoded little-endian f32; audio is
 * never stored, and nothing here leaves the device. Writes are atomic so a
 * crash mid-save cannot leave a half-written profile file, and a corrupt file
 * reads as "no profiles" — voice memory is an enhancement, never a blocker.
 */

export const SPEAKER_PROFILES_FILENAME = 'speaker-profiles.json'
export const SPEAKER_PROFILES_VERSION = 1
/** Newest samples kept per profile: enough for varied conditions, still small. */
export const MAX_SAMPLES_PER_PROFILE = 20

export interface SpeakerSample {
	/** Base64 little-endian f32 values. */
	embedding: string
	dims: number
	recordedAt: string
}

export interface SpeakerProfile {
	id: string
	name: string
	createdAt: string
	updatedAt: string
	samples: SpeakerSample[]
}

export interface SpeakerProfilesFile {
	version: number
	profiles: SpeakerProfile[]
}

export function emptyProfiles(): SpeakerProfilesFile {
	return { version: SPEAKER_PROFILES_VERSION, profiles: [] }
}

/** Base64 of little-endian f32, the same layout every backend produces. */
export function encodeEmbedding(values: ArrayLike<number>): { embedding: string; dims: number } {
	const buffer = new ArrayBuffer(values.length * 4)
	const view = new DataView(buffer)
	for (let index = 0; index < values.length; index += 1) view.setFloat32(index * 4, values[index], true)
	return { embedding: toBase64(new Uint8Array(buffer)), dims: values.length }
}

/** The vector a sample carries, or null when its payload or width is broken. */
export function decodeEmbedding(sample: SpeakerSample): number[] | null {
	if (!Number.isInteger(sample.dims) || sample.dims <= 0) return null
	const bytes = fromBase64(sample.embedding)
	if (!bytes || bytes.length !== sample.dims * 4) return null
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	const values = Array.from({ length: sample.dims }, () => 0)
	for (let index = 0; index < sample.dims; index += 1) values[index] = view.getFloat32(index * 4, true)
	return values.every(Number.isFinite) ? values : null
}

function toBase64(bytes: Uint8Array): string {
	let binary = ''
	// Chunked: spreading a whole embedding into String.fromCharCode can overflow the call stack.
	for (let offset = 0; offset < bytes.length; offset += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
	}
	return btoa(binary)
}

function fromBase64(text: string): Uint8Array | null {
	try {
		const binary = atob(text)
		const bytes = new Uint8Array(binary.length)
		for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
		return bytes
	} catch {
		return null
	}
}

/** Parse the file tolerantly: a broken document is "no profiles", a broken profile is dropped. */
export function parseProfiles(text: string): SpeakerProfilesFile {
	let raw: unknown
	try {
		raw = JSON.parse(text)
	} catch {
		return emptyProfiles()
	}
	if (!isRecord(raw) || !Array.isArray(raw.profiles)) return emptyProfiles()
	const profiles: SpeakerProfile[] = []
	for (const candidate of raw.profiles) {
		const profile = parseProfile(candidate)
		if (profile) profiles.push(profile)
	}
	return { version: SPEAKER_PROFILES_VERSION, profiles }
}

function parseProfile(raw: unknown): SpeakerProfile | null {
	if (!isRecord(raw)) return null
	const { id, name, createdAt, updatedAt } = raw
	if (typeof id !== 'string' || !id) return null
	if (typeof name !== 'string' || !name.trim()) return null
	if (typeof createdAt !== 'string' || typeof updatedAt !== 'string') return null
	const samples = Array.isArray(raw.samples) ? raw.samples.map(parseSample).filter((sample): sample is SpeakerSample => sample !== null) : []
	return { id, name: name.trim(), createdAt, updatedAt, samples: capSamples(samples) }
}

function parseSample(raw: unknown): SpeakerSample | null {
	if (!isRecord(raw)) return null
	const { embedding, dims, recordedAt } = raw
	if (typeof embedding !== 'string' || typeof dims !== 'number' || typeof recordedAt !== 'string') return null
	const sample: SpeakerSample = { embedding, dims, recordedAt }
	return decodeEmbedding(sample) ? sample : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

export function serializeProfiles(file: SpeakerProfilesFile): string {
	return JSON.stringify({ version: SPEAKER_PROFILES_VERSION, profiles: file.profiles }, null, '\t')
}

/** Keep the newest samples, so a file never grows past the cap. */
export function capSamples(samples: SpeakerSample[]): SpeakerSample[] {
	if (samples.length <= MAX_SAMPLES_PER_PROFILE) return samples
	return [...samples]
		.sort((a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt))
		.slice(0, MAX_SAMPLES_PER_PROFILE)
}

export function createProfile(
	file: SpeakerProfilesFile,
	input: { name: string; embedding: ArrayLike<number>; now?: Date; id?: string },
): SpeakerProfilesFile {
	const now = (input.now ?? new Date()).toISOString()
	const profile: SpeakerProfile = {
		id: input.id ?? newId(),
		name: input.name.trim(),
		createdAt: now,
		updatedAt: now,
		samples: capacity([{ ...encodeEmbedding(input.embedding), recordedAt: now }]),
	}
	return { ...file, profiles: [...file.profiles, profile] }
}

export function addSample(
	file: SpeakerProfilesFile,
	id: string,
	embedding: ArrayLike<number>,
	now = new Date(),
): SpeakerProfilesFile {
	const recordedAt = now.toISOString()
	return {
		...file,
		profiles: file.profiles.map((profile) =>
			profile.id === id
				? {
						...profile,
						updatedAt: recordedAt,
						samples: capacity([...profile.samples, { ...encodeEmbedding(embedding), recordedAt }]),
					}
				: profile,
		),
	}
}

export function renameProfile(file: SpeakerProfilesFile, id: string, name: string, now = new Date()): SpeakerProfilesFile {
	const trimmed = name.trim()
	return {
		...file,
		profiles: file.profiles.map((profile) =>
			profile.id === id ? { ...profile, name: trimmed, updatedAt: now.toISOString() } : profile,
		),
	}
}

/** Fold `mergedId` into `survivorId`: the survivor keeps the chosen name and both sample sets. */
export function mergeProfiles(
	file: SpeakerProfilesFile,
	survivorId: string,
	mergedId: string,
	now = new Date(),
	name?: string,
): SpeakerProfilesFile {
	const survivor = file.profiles.find((profile) => profile.id === survivorId)
	const merged = file.profiles.find((profile) => profile.id === mergedId)
	if (!survivor || !merged || survivorId === mergedId) return file
	const timestamp = now.toISOString()
	return {
		...file,
		profiles: file.profiles
			.filter((profile) => profile.id !== mergedId)
			.map((profile) =>
				profile.id === survivorId
					? {
							...profile,
							name: name?.trim() || profile.name,
							updatedAt: timestamp,
							samples: capacity([...profile.samples, ...merged.samples]),
						}
					: profile,
			),
	}
}

export function deleteProfile(file: SpeakerProfilesFile, id: string): SpeakerProfilesFile {
	return { ...file, profiles: file.profiles.filter((profile) => profile.id !== id) }
}

function capacity(samples: SpeakerSample[]): SpeakerSample[] {
	return capSamples(samples)
}

function newId(): string {
	const cryptoApi = globalThis.crypto
	if (cryptoApi && 'randomUUID' in cryptoApi) return cryptoApi.randomUUID()
	return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export async function profilesPath(): Promise<string> {
	return pathApi.join(await pathApi.appConfigDir(), SPEAKER_PROFILES_FILENAME)
}

/** The profiles file, or an empty set when it is missing or unreadable. */
export async function loadProfiles(): Promise<SpeakerProfilesFile> {
	try {
		const path = await profilesPath()
		if (!(await fs.exists(path))) return emptyProfiles()
		return parseProfiles(await fs.readTextFile(path))
	} catch (error) {
		console.error('failed to read speaker profiles:', error)
		return emptyProfiles()
	}
}

/** Publish a complete document without ever exposing a partially written file. */
export async function saveProfiles(file: SpeakerProfilesFile): Promise<void> {
	const path = await profilesPath()
	const temporary = `${path}.tmp-${Date.now()}`
	const backup = `${path}.bak-${Date.now()}`
	try {
		await fs.writeTextFile(temporary, serializeProfiles(file))
		try {
			await fs.rename(temporary, path)
			return
		} catch (replaceError) {
			if (!(await fs.exists(path))) throw replaceError
		}
		await fs.rename(path, backup)
		try {
			await fs.rename(temporary, path)
		} catch (error) {
			try {
				await fs.rename(backup, path)
			} catch (rollbackError) {
				console.error('failed to restore speaker profiles after write failure:', rollbackError)
			}
			throw error
		}
		try {
			await fs.remove(backup)
		} catch (error) {
			console.warn('failed to remove the speaker profiles backup:', error)
		}
	} finally {
		try {
			if (await fs.exists(temporary)) await fs.remove(temporary)
		} catch {
			/* best-effort temporary cleanup */
		}
	}
}

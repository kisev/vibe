import * as pathApi from '@tauri-apps/api/path'
import * as fs from '@tauri-apps/plugin-fs'
import { basename } from './path'
import {
	indexForNewMeeting,
	MEETING_INDEX_FILENAME,
	newVariantId,
	TRANSCRIPT_EXTENSION as TRANSCRIPT_EXTENSION_CONST,
	variantFileName,
	type TranscriptVariant,
} from './meeting-model'
import type { SpeakerMemory, SpeakerNameSources, StoredSpeakerEmbeddings } from './speaker-memory'
import type { Segment, SpeakerNames } from './transcript'

/**
 * Transcript persistence.
 *
 * The store is *a folder of project folders*: `Documents/Vibe/<name>-<yyyyMMdd-HHmmss>/` holding
 * `transcript.vibe.json` next to a copy of the media it was transcribed from (`audio.<ext>`), so a
 * saved transcript stays playable even after the original file moves or is deleted.
 *
 * There is no index and no database — listing scans the store and derives the display name and
 * creation date from the folder name, so the list never has to read (and parse) every transcript.
 * Legacy flat saves (`Documents/Vibe/<name>-<stamp>.vibe.json`) are still listed, read, renamed and
 * deleted in place; only new saves use project folders.
 *
 * Every operation here is best-effort: failures are logged and reported as null/empty so a broken
 * disk, a missing folder or a corrupt file can never break the transcription flow. The one
 * exception is a diarized save, which refuses by name when its media copy cannot be written —
 * a record whose speaker panel would die on reopen is worse than a failed save.
 */

export const TRANSCRIPTS_FOLDER = 'Vibe'
export const TRANSCRIPT_EXTENSION = TRANSCRIPT_EXTENSION_CONST
/** Name of the record inside a project folder. */
export const TRANSCRIPT_FILENAME = `transcript${TRANSCRIPT_EXTENSION}`
/** Meeting variants live in this subfolder of the meeting's project folder. */
export const MEETING_VARIANTS_FOLDER = 'transcripts'

export const TRANSCRIPT_VERSION = 1

/** One per-device capture stored in the project, next to the mixed `audio.*` file. */
export interface RecordingTrack {
	/** Path relative to the project folder, e.g. `tracks/1-USB Mic.wav`. */
	file: string
	/** The device the track belongs to. */
	name: string
	/** The device disappeared mid-recording, so this track ends before the others. */
	truncated?: boolean
}

/** Folder inside a project holding one PCM track per captured device, beside the mixed audio. */
export const TRACKS_FOLDER = 'tracks'

export interface TranscriptRecord {
	version: number
	name: string
	sourcePath: string
	/** ISO 8601 */
	createdAt: string
	language?: string
	modelPath?: string | null
	/** Filename of the media copy inside the project folder, relative to it (e.g. `audio.mp3`). */
	audioFile?: string
	/** Per-device tracks of a recording made from several devices. */
	tracks?: RecordingTrack[]
	segments: Segment[]
	/** Names the user gave the diarized speakers, by zero-based speaker index. */
	speakerNames?: SpeakerNames
	/** Where each speaker name came from; a user-typed name is never overwritten. */
	speakerNameSources?: SpeakerNameSources
	/** Voice memory of this recording: confidence, proposal state, excerpt path. */
	speakerMemory?: SpeakerMemory
	/** Per-speaker embeddings, so opening the transcript can re-evaluate names. */
	speakerEmbeddings?: StoredSpeakerEmbeddings
	/** Temporary excerpt files; a pruned temp folder simply means "no excerpt". */
	speakerExcerpts?: Record<number, string>
	/** Last AI summary of this transcript, when one was made. */
	summary?: string
	/** Questions asked about this transcript and the model's answers, oldest first. */
	thread?: AiThreadEntry[]
}

export interface AiThreadEntry {
	question: string
	answer: string
}

function parseThread(value: unknown): AiThreadEntry[] | undefined {
	if (!Array.isArray(value)) return undefined
	const entries = value.filter(
		(entry): entry is AiThreadEntry =>
			typeof entry === 'object' && entry !== null && typeof entry.question === 'string' && typeof entry.answer === 'string',
	)
	return entries.length > 0 ? entries : undefined
}

export interface TranscriptEntry {
	/** absolute path of the .vibe.json file (inside its project folder, for non-legacy saves) */
	path: string
	/** display name, derived from the filename */
	name: string
	/** parsed from the filename stamp; falls back to the epoch when unparsable */
	createdAt: Date
	/** Updated stable media path when returned by renameTranscript. */
	mediaPath?: string
}

export interface SaveTranscriptInput {
	name: string
	sourcePath: string
	/** Custom root for project folders; null/undefined uses Documents/Vibe. */
	projectsPath?: string | null
	/** Vibe-created media is removed only after its project copy and metadata are durable. */
	moveSourceMedia?: boolean
	/** Vibe-created per-device tracks, staged in the temp folder. */
	tracks?: { path: string; name: string; truncated?: boolean }[]
	segments: Segment[]
	language?: string
	modelPath?: string | null
	createdAt?: Date
	/** Voice memory captured with the transcript, when it was requested. */
	speakerNames?: SpeakerNames
	speakerNameSources?: SpeakerNameSources
	speakerMemory?: SpeakerMemory
	speakerEmbeddings?: StoredSpeakerEmbeddings
	speakerExcerpts?: Record<number, string>
}

export interface SaveTranscriptResult {
	recordPath: string
	/** Stable playback path: the project media copy when one was made, otherwise the source. */
	mediaPath: string
	/** The meeting this save created or joined; every save is the first variant of one. */
	meetingFolder: string
	meetingId: string
	variantId: string
}

/** A save that refused to write a record it could not make playable after a restart. */
export interface SaveTranscriptFailure {
	/** The record carries diarized speakers or voice memory, so a playable media copy is mandatory. */
	reason: 'media-copy'
	/** Path-level detail for the log. */
	message: string
}

/** What `saveTranscript` answers: a result, a named refusal, or null for a silent best-effort failure. */
export type SaveTranscriptOutcome = SaveTranscriptResult | SaveTranscriptFailure | null

export function isSaveTranscriptFailure(value: SaveTranscriptOutcome): value is SaveTranscriptFailure {
	return value !== null && 'reason' in value
}

/**
 * A record with diarized segments or voice memory must keep a playable media copy: its speaker
 * panel reads excerpts from the copy, so an external or temp path would die with the source.
 */
function needsMediaCopy(input: Pick<SaveTranscriptInput, 'segments' | 'speakerMemory'>): boolean {
	return Boolean(input.speakerMemory && Object.keys(input.speakerMemory).length > 0) || input.segments.some((segment) => segment.speaker != null)
}

function pad(value: number, length = 2) {
	return String(value).padStart(length, '0')
}

/** `yyyyMMdd-HHmmss` in local time — sortable and readable in the file manager. */
function stamp(date: Date) {
	return (
		`${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` + `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
	)
}

const stampPattern = /-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/

function parseStamp(stem: string): { name: string; createdAt: Date } {
	const match = stem.match(stampPattern)
	if (!match) return { name: stem, createdAt: new Date(0) }
	const [, year, month, day, hours, minutes, seconds] = match
	const createdAt = new Date(Number(year), Number(month) - 1, Number(day), Number(hours), Number(minutes), Number(seconds))
	return {
		name: stem.slice(0, match.index) || stem,
		createdAt: Number.isNaN(createdAt.getTime()) ? new Date(0) : createdAt,
	}
}

/** Strip the extension and anything a file system would object to. */
function toFileStem(name: string) {
	const withoutExtension = name.replace(/\.[^./\\]+$/, '')
	const cleaned = withoutExtension
		.replace(/[/\\?%*:|"<>]/g, '-')
		// eslint-disable-next-line no-control-regex
		.replace(/[\u0000-\u001f]/g, '')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/^\.+/, '')
	return (cleaned || 'transcript').slice(0, 120)
}

/** Containing folder of a path, or `''` when there is none. */
function parentOf(path: string) {
	const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
	return index > 0 ? path.slice(0, index) : ''
}

/** Lowercase-free extension of a filename, without the dot; `''` when it has none. */
function extensionOf(path: string) {
	const name = basename(path)
	const dot = name.lastIndexOf('.')
	if (dot <= 0) return ''
	const extension = name.slice(dot + 1)
	return /^[A-Za-z0-9]{1,10}$/.test(extension) ? extension : ''
}

/** A project save is a `transcript.vibe.json` inside its own folder; anything else is legacy flat. */
function isProjectRecordPath(path: string) {
	return basename(path) === TRANSCRIPT_FILENAME
}

/** Absolute path of the store folder, created on demand. */
export async function transcriptsFolder(projectsPath?: string | null): Promise<string> {
	const folder = projectsPath || (await pathApi.join(await pathApi.documentDir(), TRANSCRIPTS_FOLDER))
	if (!(await fs.exists(folder))) await fs.mkdir(folder, { recursive: true })
	return folder
}

function isRecord(value: unknown): value is TranscriptRecord {
	if (typeof value !== 'object' || value === null) return false
	const candidate = value as Partial<TranscriptRecord>
	return typeof candidate.name === 'string' && Array.isArray(candidate.segments)
}

/** Only numeric speaker indexes with non-empty names survive; anything else in the file is ignored. */
function parseSpeakerNames(value: unknown): SpeakerNames | undefined {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
	const names: SpeakerNames = {}
	for (const [key, name] of Object.entries(value as Record<string, unknown>)) {
		const speaker = Number(key)
		if (Number.isInteger(speaker) && speaker >= 0 && typeof name === 'string' && name.trim()) names[speaker] = name.trim()
	}
	return Object.keys(names).length ? names : undefined
}

/** Keep only numeric keys; the value is trusted once the caller validates its shape. */
function numericEntries<T>(value: unknown, valid: (entry: unknown) => entry is T): Record<number, T> | undefined {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
	const result: Record<number, T> = {}
	for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
		const index = Number(key)
		if (Number.isInteger(index) && index >= 0 && valid(entry)) result[index] = entry
	}
	return Object.keys(result).length ? result : undefined
}

function isSpeakerNameSource(value: unknown): value is SpeakerNameSources[number] {
	return value === 'user' || value === 'auto' || value === 'confirm'
}

function isSpeakerMemoryEntry(value: unknown): value is SpeakerMemory[number] {
	return typeof value === 'object' && value !== null && typeof (value as SpeakerMemory[number]).confidence === 'number'
}

function isSpeakerEmbedding(value: unknown): value is StoredSpeakerEmbeddings[number] {
	const entry = value as Partial<StoredSpeakerEmbeddings[number]> | null
	return typeof entry === 'object' && entry !== null && typeof entry.embedding === 'string' && typeof entry.dims === 'number'
}

function isExcerptPath(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0
}

function serialize(record: object) {
	return JSON.stringify(record, null, '\t')
}

let temporaryFileCounter = 0

/** Publish a complete JSON record without exposing a partially written target. */
async function writeRecordAtomic(target: string, record: object) {
	temporaryFileCounter += 1
	const temporary = `${target}.tmp-${Date.now()}-${temporaryFileCounter}`
	const backup = `${target}.bak-${Date.now()}-${temporaryFileCounter}`
	await fs.writeTextFile(temporary, serialize(record))
	try {
		try {
			await fs.rename(temporary, target)
			return
		} catch (replaceError) {
			if (!(await fs.exists(target))) throw replaceError
		}

		// Some platforms do not replace an existing file with rename. Keep a rollback copy while
		// swapping it, so a failed second rename never destroys the last durable record.
		await fs.rename(target, backup)
		try {
			await fs.rename(temporary, target)
		} catch (error) {
			try {
				await fs.rename(backup, target)
			} catch (rollbackError) {
				console.error('failed to restore transcript metadata after write failure:', target, rollbackError)
			}
			throw error
		}
		try {
			await fs.remove(backup)
		} catch (error) {
			console.warn('failed to remove transcript metadata backup:', backup, error)
		}
	} finally {
		try {
			if (await fs.exists(temporary)) await fs.remove(temporary)
		} catch {
			/* best-effort temporary cleanup */
		}
	}
}

async function removeFolderBestEffort(folder: string) {
	try {
		await fs.remove(folder, { recursive: true })
	} catch (error) {
		console.warn('failed to clean incomplete transcript project:', folder, error)
	}
}

/** mkdir itself is the reservation: concurrent saves cannot both claim the same candidate. */
async function reserveProjectFolder(root: string, name: string, createdAt: Date) {
	const stem = toFileStem(name)
	const suffix = stamp(createdAt)
	for (let attempt = 1; ; attempt += 1) {
		const folderName = attempt === 1 ? `${stem}-${suffix}` : `${stem}-${attempt}-${suffix}`
		const candidate = await pathApi.join(root, folderName)
		try {
			await fs.mkdir(candidate)
			return candidate
		} catch (error) {
			if (await fs.exists(candidate)) continue
			throw error
		}
	}
}

/**
 * Store the transcribed media next to its record so the project folder stays self-contained.
 * Every source is copied first. Vibe-created staging media is removed only after final metadata is
 * durable; imported media always remains user-owned.
 */
async function copySourceMedia(projectFolder: string, sourcePath: string): Promise<{ audioFile: string; path: string } | undefined> {
	const extension = extensionOf(sourcePath)
	if (!sourcePath || !extension) return undefined
	const audioFile = `audio.${extension}`
	const target = await pathApi.join(projectFolder, audioFile)
	await fs.copyFile(sourcePath, target)
	return { audioFile, path: target }
}

/** A device name is not a filename: strip separators, control characters and trailing dots. */
function sanitizeTrackStem(value: string) {
	const forbidden = new Set(['\\', '/', ':', '*', '?', '"', '<', '>', '|'])
	const cleaned = Array.from(value)
		.map((character) => (forbidden.has(character) || character.charCodeAt(0) < 0x20 ? '_' : character))
		.join('')
	return cleaned.trim().replace(/[. ]+$/g, '') || 'device'
}

/** Keep only well-formed track entries that stay inside the project's `tracks/` folder. */
function parseRecordingTracks(value: unknown): RecordingTrack[] | undefined {
	if (!Array.isArray(value)) return undefined
	const tracks = value.filter(
		(entry): entry is RecordingTrack =>
			typeof entry === 'object' &&
			entry !== null &&
			typeof (entry as RecordingTrack).file === 'string' &&
			(entry as RecordingTrack).file.startsWith(`${TRACKS_FOLDER}/`) &&
			!((entry as RecordingTrack).file.includes('../') || (entry as RecordingTrack).file.includes('..\\')) &&
			typeof (entry as RecordingTrack).name === 'string',
	)
	return tracks.length > 0 ? tracks : undefined
}

/**
 * Copy the staged per-device tracks under `tracks/` in the project. They are copied, not moved:
 * the temp files are removed only after the project record is durable, so a failed save never
 * costs the evidence.
 */
async function copyRecordingTracks(projectFolder: string, tracks: SaveTranscriptInput['tracks']): Promise<RecordingTrack[]> {
	if (!tracks?.length) return []
	const folder = await pathApi.join(projectFolder, TRACKS_FOLDER)
	await fs.mkdir(folder, { recursive: true })
	const saved: RecordingTrack[] = []
	let index = 0
	for (const track of tracks) {
		index += 1
		const extension = extensionOf(track.path) || 'wav'
		const file = `${TRACKS_FOLDER}/${pad(index)}-${sanitizeTrackStem(track.name)}.${extension}`
		try {
			await fs.copyFile(track.path, await pathApi.join(projectFolder, file))
			saved.push({ file, name: track.name, ...(track.truncated ? { truncated: true } : {}) })
		} catch (error) {
			console.warn('failed to copy a recording track; the mix and the other tracks are kept:', track.path, error)
		}
	}
	return saved
}

/**
 * Write one transcript into the store as a project folder holding the record and a copy of its
 * media.
 *
 * A record with diarized speakers or voice memory must carry a playable copy — playback resolves
 * to it after a restart — so a save whose copy fails refuses with a named failure instead of
 * storing an external or temp path. Every other failure stays best-effort: logged and reported as
 * null so a broken disk can never break the transcription flow.
 */

export async function saveTranscript(input: SaveTranscriptInput): Promise<SaveTranscriptOutcome> {
	let projectFolder: string | null = null
	try {
		const createdAt = input.createdAt ?? new Date()
		const folder = await transcriptsFolder(input.projectsPath)
		projectFolder = await reserveProjectFolder(folder, input.name, createdAt)
		const variantsFolder = await pathApi.join(projectFolder, MEETING_VARIANTS_FOLDER)
		await fs.mkdir(variantsFolder, { recursive: true })
		const variantId = newVariantId(createdAt)
		const target = await pathApi.join(variantsFolder, variantFileName(variantId))
		const baseRecord: TranscriptRecord = {
			version: TRANSCRIPT_VERSION,
			name: input.name,
			sourcePath: input.sourcePath,
			createdAt: createdAt.toISOString(),
			language: input.language,
			modelPath: input.modelPath ?? null,
			segments: input.segments,
			...(input.speakerNames ? { speakerNames: input.speakerNames } : {}),
			...(input.speakerNameSources ? { speakerNameSources: input.speakerNameSources } : {}),
			...(input.speakerMemory ? { speakerMemory: input.speakerMemory } : {}),
			...(input.speakerEmbeddings ? { speakerEmbeddings: input.speakerEmbeddings } : {}),
			...(input.speakerExcerpts ? { speakerExcerpts: input.speakerExcerpts } : {}),
		}

		let media: { audioFile: string; path: string } | undefined
		let copyError: unknown
		try {
			media = await copySourceMedia(projectFolder, input.sourcePath)
		} catch (error) {
			copyError = error
		}
		if (!media) {
			if (input.moveSourceMedia) throw copyError ?? new Error(`Vibe-created media has no usable extension: ${input.sourcePath}`)
			if (needsMediaCopy(input)) {
				console.warn('refusing to save a diarized transcript without a media copy:', input.sourcePath, copyError)
				await removeFolderBestEffort(projectFolder)
				return { reason: 'media-copy', message: `could not copy ${input.sourcePath} into ${projectFolder}` }
			}
			if (copyError) console.warn('failed to copy imported media; saving its external source path:', input.sourcePath, copyError)
		}

		const tracks = await copyRecordingTracks(projectFolder, input.tracks)
		const record: TranscriptRecord = {
			...baseRecord,
			...(media ? { audioFile: media.audioFile } : {}),
			...(tracks.length > 0 ? { tracks } : {}),
			...(input.moveSourceMedia && media ? { sourcePath: media.path } : {}),
		}
		await writeRecordAtomic(target, record)

		// The meeting index is what the list reads; the record is one of its variants.
		const variant: TranscriptVariant = {
			id: variantId,
			createdAt: createdAt.toISOString(),
			modelPath: input.modelPath ?? null,
			language: input.language,
			file: variantFileName(variantId),
		}
		const index = indexForNewMeeting(input.name, record.sourcePath, record, variant)
		await writeRecordAtomic(await pathApi.join(projectFolder, MEETING_INDEX_FILENAME), index)

		if (input.moveSourceMedia) {
			try {
				await fs.remove(input.sourcePath)
			} catch (error) {
				// The final project is complete; leaving a staged duplicate is safer than hiding it.
				console.warn('failed to remove staged media after publishing its project:', input.sourcePath, error)
			}
			// The project now holds its own copies; the staged tracks are only duplicates.
			for (const track of input.tracks ?? []) await fs.remove(track.path).catch(() => undefined)
		}
		return {
			recordPath: target,
			mediaPath: media?.path ?? input.sourcePath,
			meetingFolder: projectFolder,
			meetingId: index.id,
			variantId,
		}
	} catch (error) {
		console.warn('failed to save transcript:', error)
		if (projectFolder) await removeFolderBestEffort(projectFolder)
		return null
	}
}

/**
 * Every saved transcript, newest first: project folders plus legacy flat files. Reads folder and
 * file *names* only — never the records themselves.
 */
export async function listTranscripts(projectsPath?: string | null): Promise<TranscriptEntry[]> {
	try {
		const folder = projectsPath || (await pathApi.join(await pathApi.documentDir(), TRANSCRIPTS_FOLDER))
		if (!(await fs.exists(folder))) return []
		const entries = await fs.readDir(folder)
		const found: TranscriptEntry[] = []
		for (const entry of entries) {
			if (entry.isDirectory) {
				const record = await pathApi.join(folder, entry.name, TRANSCRIPT_FILENAME)
				if (!(await fs.exists(record))) continue
				const { name, createdAt } = parseStamp(entry.name)
				found.push({ path: record, name, createdAt })
				continue
			}
			if (!entry.name.endsWith(TRANSCRIPT_EXTENSION)) continue
			const stem = entry.name.slice(0, -TRANSCRIPT_EXTENSION.length)
			const { name, createdAt } = parseStamp(stem)
			found.push({ path: await pathApi.join(folder, entry.name), name, createdAt })
		}
		return found.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.path.localeCompare(a.path))
	} catch (error) {
		console.warn('failed to list transcripts:', error)
		return []
	}
}

/** Read and validate one transcript. Corrupt or foreign files resolve to null. */
export async function readTranscript(path: string): Promise<TranscriptRecord | null> {
	try {
		const raw = await fs.readTextFile(path)
		const parsed: unknown = JSON.parse(raw)
		if (!isRecord(parsed)) {
			console.warn('skipping malformed transcript:', path)
			return null
		}
		return {
			version: typeof parsed.version === 'number' ? parsed.version : TRANSCRIPT_VERSION,
			name: parsed.name,
			sourcePath: typeof parsed.sourcePath === 'string' ? parsed.sourcePath : '',
			createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : new Date(0).toISOString(),
			language: typeof parsed.language === 'string' ? parsed.language : undefined,
			modelPath: typeof parsed.modelPath === 'string' ? parsed.modelPath : null,
			audioFile: typeof parsed.audioFile === 'string' && parsed.audioFile ? basename(parsed.audioFile) : undefined,
			tracks: parseRecordingTracks(parsed.tracks),
			segments: parsed.segments.filter(
				(segment): segment is Segment => typeof segment === 'object' && segment !== null && typeof (segment as Segment).text === 'string',
			),
			speakerNames: parseSpeakerNames(parsed.speakerNames),
			speakerNameSources: numericEntries(parsed.speakerNameSources, isSpeakerNameSource),
			speakerMemory: numericEntries(parsed.speakerMemory, isSpeakerMemoryEntry),
			speakerEmbeddings: numericEntries(parsed.speakerEmbeddings, isSpeakerEmbedding),
			speakerExcerpts: numericEntries(parsed.speakerExcerpts, isExcerptPath),
			summary: typeof parsed.summary === 'string' ? parsed.summary : undefined,
			thread: parseThread(parsed.thread),
		}
	} catch (error) {
		console.warn('failed to read transcript:', path, error)
		return null
	}
}

/**
 * Absolute path of the media copy stored beside a record, when the project folder still has one.
 * Legacy flat saves (and records whose copy was deleted) resolve to null — the caller falls back to
 * `record.sourcePath`.
 */
export async function resolveProjectAudio(jsonPath: string, record: TranscriptRecord): Promise<string | null> {
	try {
		if (!record.audioFile) return null
		// A meeting variant lives in `<meeting>/transcripts/` but keeps its media beside the
		// meeting, so the record's relative `audioFile` resolves from one level up.
		let base = await pathApi.dirname(jsonPath)
		if (basename(base) === MEETING_VARIANTS_FOLDER) base = await pathApi.dirname(base)
		const audioPath = await pathApi.join(base, record.audioFile)
		return (await fs.exists(audioPath)) ? audioPath : null
	} catch (error) {
		console.warn('failed to resolve the transcript media copy:', jsonPath, error)
		return null
	}
}

/**
 * Rewrite the segments of an already stored transcript, keeping every other field untouched.
 * Used by inline editing, which changes text only.
 * @returns whether the file now holds the new segments (never throws).
 */
export async function updateTranscriptSegments(
	path: string,
	segments: Segment[],
	/** The run that produced these segments, when they came from a fresh transcription:
	 * the record's model and language describe the run that made it, so a re-transcribed
	 * recording does not keep the model of the transcription it replaced. */
	run?: { language: string; modelPath: string | null },
): Promise<boolean> {
	try {
		const record = await readTranscript(path)
		if (!record) return false
		await writeRecordAtomic(path, {
			...record,
			segments,
			...(run ? { language: run.language, modelPath: run.modelPath } : {}),
		})
		return true
	} catch (error) {
		console.warn('failed to update transcript segments:', path, error)
		return false
	}
}

/** Store the speaker names alongside an already saved transcript. @returns whether it was written. */
export async function updateTranscriptSpeakerNames(path: string, speakerNames: SpeakerNames): Promise<boolean> {
	try {
		const record = await readTranscript(path)
		if (!record) return false
		await writeRecordAtomic(path, { ...record, speakerNames })
		return true
	} catch (error) {
		console.warn('failed to update transcript speaker names:', path, error)
		return false
	}
}

/** Persist the whole speaker state of a saved transcript in one write. */
export async function updateTranscriptSpeakers(
	path: string,
	input: {
		speakerNames?: SpeakerNames
		speakerNameSources?: SpeakerNameSources
		speakerMemory?: SpeakerMemory
		speakerEmbeddings?: StoredSpeakerEmbeddings
		speakerExcerpts?: Record<number, string>
		/** Replacement segments, when merging two speakers relabels them. */
		segments?: Segment[]
	},
): Promise<boolean> {
	try {
		const record = await readTranscript(path)
		if (!record) return false
		await writeRecordAtomic(path, {
			...record,
			segments: input.segments ?? record.segments,
			speakerNames: input.speakerNames,
			speakerNameSources: input.speakerNameSources,
			speakerMemory: input.speakerMemory,
			speakerEmbeddings: input.speakerEmbeddings,
			speakerExcerpts: input.speakerExcerpts,
		})
		return true
	} catch (error) {
		console.warn('failed to update transcript speakers:', path, error)
		return false
	}
}

/** Store the question-and-answer thread alongside an already saved transcript. */ export async function updateTranscriptThread(
	path: string,
	thread: AiThreadEntry[],
): Promise<boolean> {
	try {
		const record = await readTranscript(path)
		if (!record) return false
		await writeRecordAtomic(path, { ...record, thread: thread.length > 0 ? thread : undefined })
		return true
	} catch (error) {
		console.warn('failed to update transcript thread:', path, error)
		return false
	}
}

/** Store the AI summary alongside an already saved transcript. @returns whether it was written. */
export async function updateTranscriptSummary(path: string, summary: string): Promise<boolean> {
	try {
		const record = await readTranscript(path)
		if (!record) return false
		await writeRecordAtomic(path, { ...record, summary })
		return true
	} catch (error) {
		console.warn('failed to update transcript summary:', path, error)
		return false
	}
}

/**
 * Fired on `window` whenever the store changed (a save or a delete) so open lists can refresh
 * without the writer having to know about them.
 */
export const TRANSCRIPTS_CHANGED_EVENT = 'vibe:transcripts-changed'

export function notifyTranscriptsChanged() {
	window.dispatchEvent(new CustomEvent(TRANSCRIPTS_CHANGED_EVENT))
}

/**
 * Fired on `window` with `{ folder }` before a meeting's files are removed. The player bar's
 * audio element and the speaker-excerpt player listen and let go of that meeting's files: on
 * Linux and Windows an open media element keeps the file locked, which would make the removal
 * fail even though the app itself is the only holder.
 */
export const PLAYBACK_RELEASE_EVENT = 'vibe:playback-release'

/** Ask every playback surface in this window to let go of one meeting's files. */
export function releasePlaybackHolds(meetingFolder: string) {
	if (typeof window === 'undefined') return
	window.dispatchEvent(new CustomEvent(PLAYBACK_RELEASE_EVENT, { detail: { folder: meetingFolder } }))
}

/** How long a retried removal waits for the released file handles to actually close. */
export const PLAYBACK_RELEASE_SETTLE_MS = 250

/**
 * Remove a meeting's files with the app's own playback holds released first. An audio element
 * gives up its file handle asynchronously, so a first removal can still race it: wait a beat,
 * release again, and retry exactly once. A removal that fails twice — including one that
 * rejects rather than returning false — is reported as false: the caller keeps the row and
 * names the failure instead of pretending the delete worked. Only removals that delete the
 * meeting's media belong here; a variant-only removal touches no media file and must not
 * tear down the playback of the meeting that stays open.
 */
export async function deleteWithPlaybackHoldsReleased(meetingFolder: string, remove: () => Promise<boolean>): Promise<boolean> {
	releasePlaybackHolds(meetingFolder)
	if (await attemptRemoval(remove)) return true
	await new Promise((resolve) => setTimeout(resolve, PLAYBACK_RELEASE_SETTLE_MS))
	releasePlaybackHolds(meetingFolder)
	return attemptRemoval(remove)
}

/** One removal attempt: a rejection is a failed attempt, not an unhandled one. */
async function attemptRemoval(remove: () => Promise<boolean>): Promise<boolean> {
	try {
		return await remove()
	} catch (error) {
		console.warn('meeting removal failed:', error)
		return false
	}
}

/**
 * Remove one transcript: the whole project folder (media copy included) for project saves, the
 * single file for legacy ones. Returns whether it is gone.
 */
export async function deleteTranscript(path: string): Promise<boolean> {
	try {
		// Speaker excerpts live in the app temp folder, outside the project; deleting the
		// transcript is the moment they stop being referenced. Best effort: the temp folder's
		// own prune is the backstop.
		const record = await readTranscript(path).catch(() => null)
		const excerpts = Object.values(record?.speakerExcerpts ?? {})
		if (isProjectRecordPath(path)) {
			await fs.remove(await pathApi.dirname(path), { recursive: true })
		} else {
			await fs.remove(path)
		}
		for (const excerpt of excerpts) {
			try {
				await fs.remove(excerpt)
			} catch {
				/* the daily temp-folder prune catches anything left behind */
			}
		}
		return true
	} catch (error) {
		console.warn('failed to delete transcript:', path, error)
		return false
	}
}

/**
 * Remove every saved transcript in the projects folder. The folder itself stays — only what Vibe
 * put there goes, so anything else the user keeps alongside it survives.
 * @returns how many were deleted and how many resisted.
 */
export async function deleteAllTranscripts(projectsPath?: string | null): Promise<{ deleted: number; failed: number }> {
	const entries = await listTranscripts(projectsPath)
	let deleted = 0
	for (const entry of entries) {
		if (await deleteTranscript(entry.path)) deleted++
	}
	return { deleted, failed: entries.length - deleted }
}

/** The stamp suffix of a folder/file stem, or a fresh one when the old name carries none. */
function keptStampOf(stem: string) {
	const match = stem.match(stampPattern)
	return match ? stem.slice(match.index) : `-${stamp(new Date())}`
}

/**
 * Rename a stored transcript: updates the record's `name` and moves the project folder (legacy: the
 * file) to one carrying the new name while keeping the original timestamp stamp.
 * @returns the new entry, or null on failure (never throws).
 */
export async function renameTranscript(path: string, newName: string): Promise<TranscriptEntry | null> {
	try {
		const record = await readTranscript(path)
		if (!record) return null
		const stem = toFileStem(newName)

		if (isProjectRecordPath(path)) {
			const projectFolder = await pathApi.dirname(path)
			const oldFolderName = basename(projectFolder)
			const keptStamp = keptStampOf(oldFolderName)
			const root = parentOf(projectFolder) || (await transcriptsFolder())
			let renamedFolder = projectFolder
			let folderName = oldFolderName

			if (`${stem}${keptStamp}` !== oldFolderName) {
				for (let attempt = 1; ; attempt += 1) {
					folderName = `${stem}${attempt === 1 ? '' : `-${attempt}`}${keptStamp}`
					const candidate = await pathApi.join(root, folderName)
					if (await fs.exists(candidate)) continue
					try {
						await fs.rename(projectFolder, candidate)
						renamedFolder = candidate
						break
					} catch (error) {
						if (await fs.exists(candidate)) continue
						throw error
					}
				}
			}

			const target = await pathApi.join(renamedFolder, TRANSCRIPT_FILENAME)
			let sourcePath = record.sourcePath
			if (record.audioFile) {
				const oldAudioPath = await pathApi.join(projectFolder, record.audioFile)
				if (record.sourcePath === oldAudioPath) sourcePath = await pathApi.join(renamedFolder, record.audioFile)
			}
			try {
				await writeRecordAtomic(target, { ...record, name: stem, sourcePath })
			} catch (error) {
				if (renamedFolder !== projectFolder) {
					try {
						await fs.rename(renamedFolder, projectFolder)
					} catch (rollbackError) {
						console.error('failed to roll back transcript project rename:', renamedFolder, rollbackError)
					}
				}
				throw error
			}
			return {
				path: target,
				name: stem,
				createdAt: parseStamp(folderName).createdAt,
				mediaPath: record.audioFile ? await pathApi.join(renamedFolder, record.audioFile) : record.sourcePath,
			}
		}

		const filename = basename(path)
		const oldStem = filename.slice(0, -TRANSCRIPT_EXTENSION.length)
		const keptStamp = keptStampOf(oldStem)
		const folder = parentOf(path) || (await transcriptsFolder())
		let target = path
		if (`${stem}${keptStamp}${TRANSCRIPT_EXTENSION}` !== filename) {
			for (let attempt = 1; ; attempt += 1) {
				const candidate = await pathApi.join(folder, `${stem}${attempt === 1 ? '' : `-${attempt}`}${keptStamp}${TRANSCRIPT_EXTENSION}`)
				if (await fs.exists(candidate)) continue
				target = candidate
				break
			}
		}
		await writeRecordAtomic(target, { ...record, name: stem })
		if (target === path) return { path, name: stem, createdAt: parseStamp(oldStem).createdAt, mediaPath: record.sourcePath }
		await fs.remove(path)
		return { path: target, name: stem, createdAt: parseStamp(target.slice(0, -TRANSCRIPT_EXTENSION.length)).createdAt, mediaPath: record.sourcePath }
	} catch (error) {
		console.warn('failed to rename transcript:', path, error)
		return null
	}
}

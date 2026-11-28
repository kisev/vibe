import * as pathApi from '@tauri-apps/api/path'
import * as fs from '@tauri-apps/plugin-fs'
import { basename } from './path'
import {
	MEETING_INDEX_FILENAME,
	MEETING_VERSION,
	entryFromIndex,
	indexForNewMeeting,
	meetingIdentityKey,
	newestVariant,
	newVariantId,
	normalizeIndex,
	variantFileName,
	type MeetingEntry,
	type MeetingIndex,
	type MeetingTarget,
	type TranscriptVariant,
} from './meeting-model'
import type { SpeakerMemory, SpeakerNameSources, StoredSpeakerEmbeddings } from './speaker-memory'
import type { Segment, SpeakerNames } from './transcript'
import {
	MEETING_VARIANTS_FOLDER,
	TRANSCRIPTS_FOLDER,
	TRANSCRIPT_EXTENSION,
	TRANSCRIPT_FILENAME,
	TRANSCRIPT_VERSION,
	listTranscripts,
	readTranscript,
	resolveProjectAudio,
	type TranscriptRecord,
} from './transcripts-store'

/**
 * Meetings and their transcript variants.
 *
 * A meeting is the identity the list shows: a recording, or a media file and the day it was
 * captured. Its project folder carries a `meeting.json` index and a `transcripts/` folder holding
 * one transcript record per variant, so transcribing the same audio again appends a record instead
 * of creating another row.
 *
 * Everything here is best-effort like the transcript store: a broken index or a failed migration
 * never throws, and no record is deleted before its replacement is durable.
 */

export { MEETING_INDEX_FILENAME, MEETING_VERSION }
export type { MeetingEntry, MeetingIndex, MeetingTarget, TranscriptVariant }

export interface AppendVariantInput {
	folder: string
	name: string
	/** Media to keep beside the meeting when the folder has no copy yet. */
	sourcePath: string
	createdAt?: Date
	segments: Segment[]
	language?: string
	modelPath?: string | null
	options?: Record<string, unknown>
	speakerNames?: SpeakerNames
	speakerNameSources?: SpeakerNameSources
	speakerMemory?: SpeakerMemory
	speakerEmbeddings?: StoredSpeakerEmbeddings
	speakerExcerpts?: Record<number, string>
}

export interface AppendVariantResult {
	recordPath: string
	mediaPath: string
	index: MeetingIndex
	variant: TranscriptVariant
}

interface RawRecord {
	version?: number
	name: string
	sourcePath?: string
	createdAt?: string
	language?: string
	modelPath?: string | null
	audioFile?: string
	segments: Segment[]
	speakerNames?: SpeakerNames
	[key: string]: unknown
}

function pad(value: number, length = 2) {
	return String(value).padStart(length, '0')
}

function stamp(date: Date) {
	return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

const stampPattern = /-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/

function parseStamp(stem: string): { name: string; createdAt: Date } {
	const match = stem.match(stampPattern)
	if (!match) return { name: stem, createdAt: new Date(0) }
	const [, year, month, day, hours, minutes, seconds] = match
	const createdAt = new Date(Number(year), Number(month) - 1, Number(day), Number(hours), Number(minutes), Number(seconds))
	return { name: stem.slice(0, match.index) || stem, createdAt: Number.isNaN(createdAt.getTime()) ? new Date(0) : createdAt }
}

function toFileStem(name: string) {
	const withoutExtension = name.replace(/\.[^./\\]+$/, '')
	const cleaned = withoutExtension
		.replace(/[/\\?%*:|"<>]/g, '-')
		// eslint-disable-next-line no-control-regex
		.replace(/[\u0000-\u001f]/g, '')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/^\.+/, '')
	return (cleaned || 'meeting').slice(0, 120)
}

function parentOf(path: string) {
	const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
	return index > 0 ? path.slice(0, index) : ''
}

function extensionOf(path: string) {
	const name = basename(path)
	const dot = name.lastIndexOf('.')
	if (dot <= 0) return ''
	const extension = name.slice(dot + 1)
	return /^[A-Za-z0-9]{1,10}$/.test(extension) ? extension : ''
}

/** Publish a complete JSON record without exposing a partially written target. */
async function writeRecordAtomic(target: string, record: object) {
	const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`
	const temporary = `${target}.tmp-${suffix}`
	const backup = `${target}.bak-${suffix}`
	await fs.writeTextFile(temporary, JSON.stringify(record, null, '\t'))
	try {
		try {
			await fs.rename(temporary, target)
			return
		} catch (replaceError) {
			if (!(await fs.exists(target))) throw replaceError
		}
		// Some platforms do not replace an existing file with rename. Keep a rollback copy.
		await fs.rename(target, backup)
		try {
			await fs.rename(temporary, target)
		} catch (error) {
			try {
				await fs.rename(backup, target)
			} catch (rollbackError) {
				console.error('failed to restore meeting metadata after write failure:', target, rollbackError)
			}
			throw error
		}
		try {
			await fs.remove(backup)
		} catch (error) {
			console.warn('failed to remove meeting metadata backup:', backup, error)
		}
	} finally {
		try {
			if (await fs.exists(temporary)) await fs.remove(temporary)
		} catch {
			/* best-effort temporary cleanup */
		}
	}
}

async function writeMeetingIndex(folder: string, index: MeetingIndex) {
	await writeRecordAtomic(await pathApi.join(folder, MEETING_INDEX_FILENAME), index)
}

function isRawRecord(value: unknown): value is RawRecord {
	if (typeof value !== 'object' || value === null) return false
	const candidate = value as Partial<RawRecord>
	return typeof candidate.name === 'string' && Array.isArray(candidate.segments)
}

/** Read a record without normalizing it, so migration and merging keep every stored field. */
async function readRawRecord(path: string): Promise<RawRecord | null> {
	try {
		const parsed: unknown = JSON.parse(await fs.readTextFile(path))
		return isRawRecord(parsed) ? parsed : null
	} catch (error) {
		console.warn('failed to read transcript record:', path, error)
		return null
	}
}

/** The stored index of a meeting folder, or null when it is absent or corrupt. */
export async function readMeetingIndex(folder: string): Promise<MeetingIndex | null> {
	try {
		const raw = await fs.readTextFile(await pathApi.join(folder, MEETING_INDEX_FILENAME))
		const parsed: unknown = JSON.parse(raw)
		const index = normalizeIndex(parsed)
		if (!index) return null
		// A legacy index has no meeting timestamp. Backfill it once from the oldest transcription
		// so the row keeps its place after the variants change; a read still succeeds if the write
		// fails, because the next listing derives the same value again.
		const stored = typeof parsed === 'object' && parsed !== null ? (parsed as { createdAt?: unknown }).createdAt : undefined
		if (typeof stored !== 'string' || !stored) {
			try {
				await writeMeetingIndex(folder, index)
			} catch (error) {
				console.warn('failed to backfill the meeting index:', folder, error)
			}
		}
		return index
	} catch {
		return null
	}
}

/** Absolute path of one variant's record inside its meeting folder. */
export async function variantRecordPath(folder: string, variant: Pick<TranscriptVariant, 'file'>) {
	return pathApi.join(folder, MEETING_VARIANTS_FOLDER, variant.file)
}

function variantFromRecord(record: RawRecord, id: string): TranscriptVariant {
	return {
		id,
		createdAt: typeof record.createdAt === 'string' ? record.createdAt : new Date().toISOString(),
		modelPath: typeof record.modelPath === 'string' ? record.modelPath : null,
		language: typeof record.language === 'string' ? record.language : undefined,
		file: variantFileName(id),
	}
}

/** mkdir itself is the reservation: two migrations cannot claim the same folder. */
async function reserveFolder(root: string, stem: string) {
	for (let attempt = 1; ; attempt += 1) {
		const candidate = await pathApi.join(root, attempt === 1 ? stem : `${stem}-${attempt}`)
		try {
			await fs.mkdir(candidate)
			return candidate
		} catch (error) {
			if (await fs.exists(candidate)) continue
			throw error
		}
	}
}

/** Move a project folder's `transcript.vibe.json` into the variant layout, keeping the record. */
async function migrateProjectFolder(folder: string): Promise<MeetingIndex | null> {
	const legacy = await pathApi.join(folder, TRANSCRIPT_FILENAME)
	if (!(await fs.exists(legacy))) return null
	const record = await readRawRecord(legacy)
	if (!record) return null
	try {
		const variantsFolder = await pathApi.join(folder, MEETING_VARIANTS_FOLDER)
		await fs.mkdir(variantsFolder, { recursive: true })
		const folderName = basename(folder)
		const createdAt = typeof record.createdAt === 'string' ? new Date(record.createdAt) : parseStamp(folderName).createdAt
		const id = newVariantId(Number.isNaN(createdAt.getTime()) ? new Date() : createdAt)
		const variant = variantFromRecord(record, id)
		variant.createdAt = Number.isNaN(createdAt.getTime()) ? new Date().toISOString() : createdAt.toISOString()
		await fs.writeTextFile(await pathApi.join(variantsFolder, variant.file), JSON.stringify(record, null, '\t'))
		const name = record.name || parseStamp(folderName).name
		const index = indexForNewMeeting(name, typeof record.sourcePath === 'string' ? record.sourcePath : '', record, variant)
		await writeMeetingIndex(folder, index)
		// Only now is the record durable in its new home; a failed index keeps the old file.
		try {
			await fs.remove(legacy)
		} catch (error) {
			console.warn('failed to remove the migrated transcript record:', legacy, error)
		}
		return index
	} catch (error) {
		console.warn('failed to migrate project folder to a meeting:', folder, error)
		return null
	}
}

/** Move a flat `*.vibe.json` save into a meeting folder of its own. */
async function migrateFlatRecord(root: string, fileName: string): Promise<{ folder: string; index: MeetingIndex } | null> {
	const source = await pathApi.join(root, fileName)
	const record = await readRawRecord(source)
	if (!record) return null
	try {
		const stem = fileName.slice(0, -TRANSCRIPT_EXTENSION.length)
		const folder = await reserveFolder(root, stem)
		const variantsFolder = await pathApi.join(folder, MEETING_VARIANTS_FOLDER)
		await fs.mkdir(variantsFolder, { recursive: true })
		const parsed = parseStamp(stem)
		const createdAt = typeof record.createdAt === 'string' ? new Date(record.createdAt) : parsed.createdAt
		const id = newVariantId(Number.isNaN(createdAt.getTime()) ? new Date() : createdAt)
		const variant = variantFromRecord(record, id)
		variant.createdAt = Number.isNaN(createdAt.getTime()) ? new Date().toISOString() : createdAt.toISOString()
		await fs.writeTextFile(await pathApi.join(variantsFolder, variant.file), JSON.stringify(record, null, '\t'))
		const name = record.name || parsed.name
		const index = indexForNewMeeting(name, typeof record.sourcePath === 'string' ? record.sourcePath : '', record, variant)
		await writeMeetingIndex(folder, index)
		try {
			await fs.remove(source)
		} catch (error) {
			console.warn('failed to remove the migrated flat transcript:', source, error)
		}
		return { folder, index }
	} catch (error) {
		console.warn('failed to migrate flat transcript:', fileName, error)
		return null
	}
}

interface IndexedFolder {
	folder: string
	index: MeetingIndex
}

function newestTime(index: MeetingIndex) {
	return index.variants.reduce((newest, variant) => Math.max(newest, Date.parse(variant.createdAt) || 0), 0)
}

/** Copy every variant of `donor` into `canonical`; false when a record could not be read. */
async function mergeInto(canonical: IndexedFolder, donor: IndexedFolder): Promise<boolean> {
	try {
		const variantsFolder = await pathApi.join(canonical.folder, MEETING_VARIANTS_FOLDER)
		await fs.mkdir(variantsFolder, { recursive: true })
		const additions: TranscriptVariant[] = []
		for (const variant of donor.index.variants) {
			if (canonical.index.variants.some((existing) => existing.id === variant.id)) continue
			const record = await readRawRecord(await variantRecordPath(donor.folder, variant))
			if (!record) return false
			await fs.writeTextFile(await pathApi.join(variantsFolder, variant.file), JSON.stringify(record, null, '\t'))
			additions.push({ ...variant })
		}
		if (additions.length === 0) return true
		const variants = [...canonical.index.variants, ...additions]
		canonical.index = { ...canonical.index, variants, activeVariantId: newestVariant(variants)!.id }
		await writeMeetingIndex(canonical.folder, canonical.index)
		return true
	} catch (error) {
		console.warn('failed to merge duplicate meetings:', donor.folder, error)
		return false
	}
}

/** One row per meeting: exact source-and-date duplicates collapse into the newest folder. */
async function groupMeetings(indexed: IndexedFolder[]): Promise<MeetingEntry[]> {
	const groups = new Map<string, IndexedFolder[]>()
	for (const entry of indexed) {
		const key = meetingIdentityKey(entry.index.sourcePath, entry.index.captureDate, entry.index.recordingId)
		const group = groups.get(key)
		if (group) group.push(entry)
		else groups.set(key, [entry])
	}

	const meetings: MeetingEntry[] = []
	for (const group of groups.values()) {
		const active = group.filter((entry) => !entry.index.mergedInto)
		const candidates = active.length > 0 ? active : group
		candidates.sort((a, b) => newestTime(b.index) - newestTime(a.index) || b.folder.localeCompare(a.folder))
		const canonical = candidates[0]!
		for (const donor of candidates.slice(1)) {
			if (!(await mergeInto(canonical, donor))) continue
			donor.index.mergedInto = canonical.index.id
			try {
				await writeMeetingIndex(donor.folder, donor.index)
			} catch (error) {
				// The donor may reappear next launch; variant ids make the merge idempotent.
				console.warn('failed to mark a merged meeting:', donor.folder, error)
			}
		}
		meetings.push(entryFromIndex(canonical.folder, canonical.index))
	}
	return meetings
}

/**
 * Newest capture day first, then the meeting's own creation time, then the folder name. Variant
 * times never take part: re-transcribing or deleting a transcription must not reorder the list.
 */
export function compareMeetings(a: MeetingEntry, b: MeetingEntry) {
	return b.captureDate.getTime() - a.captureDate.getTime() || b.createdAt.getTime() - a.createdAt.getTime() || b.folder.localeCompare(a.folder)
}

/**
 * Every meeting in the store, newest first. Migrates legacy project and flat saves on the way,
 * then groups duplicate transcripts of the same source and capture date into one meeting.
 */
export async function listMeetings(projectsPath?: string | null): Promise<MeetingEntry[]> {
	try {
		const root = projectsPath || (await pathApi.join(await pathApi.documentDir(), TRANSCRIPTS_FOLDER))
		if (!(await fs.exists(root))) return []
		const indexed: IndexedFolder[] = []
		for (const entry of await fs.readDir(root)) {
			if (entry.isDirectory) {
				// Not a meeting store: the model comparison lab keeps its markdown here.
				if (entry.name === 'comparisons') continue
				const folder = await pathApi.join(root, entry.name)
				const index = (await readMeetingIndex(folder)) ?? (await migrateProjectFolder(folder))
				if (index) indexed.push({ folder, index })
				continue
			}
			if (!entry.name.endsWith(TRANSCRIPT_EXTENSION)) continue
			// A legacy flat save; anything unparsable stays untouched on disk.
			const migrated = await migrateFlatRecord(root, entry.name)
			if (migrated) indexed.push(migrated)
		}
		const meetings = await groupMeetings(indexed)
		return [...meetings].sort(compareMeetings)
	} catch (error) {
		console.warn('failed to list meetings:', error)
		return []
	}
}

/** The meeting living in one folder, migrating it first when it still holds a single record. */
export async function ensureMeeting(folder: string): Promise<MeetingEntry | null> {
	const index = (await readMeetingIndex(folder)) ?? (await migrateProjectFolder(folder))
	return index ? entryFromIndex(folder, index) : null
}

/** Read one variant, resolving its media copy beside the meeting folder. */
export async function readMeetingVariant(folder: string, variant: TranscriptVariant): Promise<TranscriptRecord | null> {
	return readTranscript(await variantRecordPath(folder, variant))
}

/** The variant's playback media: the meeting's copy, else the source the record still points at. */
export async function resolveMeetingVariantAudio(folder: string, variant: TranscriptVariant): Promise<string | null> {
	const path = await variantRecordPath(folder, variant)
	const record = await readTranscript(path)
	if (!record) return null
	return (await resolveProjectAudio(path, record)) ?? record.sourcePath ?? null
}

/** Media the meeting already keeps, if any. */
export async function meetingMediaPath(folder: string): Promise<string | null> {
	try {
		for (const entry of await fs.readDir(folder)) {
			if (!entry.isDirectory && /^audio\.[A-Za-z0-9]{1,10}$/.test(entry.name)) return pathApi.join(folder, entry.name)
		}
	} catch {
		/* a missing folder simply has no media */
	}
	return null
}

/** File name a recorded video is given inside the meeting folder. */
export const MEETING_VIDEO_FILENAME = 'video.mp4'

/**
 * Move a finished recording into the meeting it belongs to and record its path in the index.
 * Returns the durable path, or null when the folder or the move failed (the caller then keeps
 * the file where it is and says so).
 */
export async function attachMeetingVideo(folder: string, sourcePath: string): Promise<string | null> {
	if (!sourcePath) return null
	try {
		const index = await readMeetingIndex(folder)
		if (!index) return null
		const target = await pathApi.join(folder, MEETING_VIDEO_FILENAME)
		if (sourcePath !== target) {
			// A previous take in this meeting is replaced, never kept beside the new one.
			try {
				if (await fs.exists(target)) await fs.remove(target)
				await fs.rename(sourcePath, target)
			} catch {
				await fs.copyFile(sourcePath, target)
				await fs.remove(sourcePath)
			}
		}
		await writeMeetingIndex(folder, { ...index, videoPath: target })
		return target
	} catch (error) {
		console.warn('failed to move the video into its meeting:', folder, error)
		return null
	}
}

/** Which variants still have a record on disk, in index order. */
export async function variantsWithAvailability(folder: string, variants: readonly TranscriptVariant[]): Promise<TranscriptVariant[]> {
	const checked: TranscriptVariant[] = []
	for (const variant of variants) {
		let available = false
		try {
			available = await fs.exists(await variantRecordPath(folder, variant))
		} catch {
			available = false
		}
		checked.push({ ...variant, available })
	}
	return checked
}

/** Copy the run's media beside the meeting once; every later variant reuses that copy. */
async function meetingMedia(entry: MeetingEntry, sourcePath: string): Promise<string | null> {
	const existing = await meetingMediaPath(entry.folder)
	if (existing) return basename(existing)
	if (!sourcePath) return null
	const extension = extensionOf(sourcePath)
	if (!extension) return null
	const audioFile = `audio.${extension}`
	try {
		await fs.copyFile(sourcePath, await pathApi.join(entry.folder, audioFile))
		return audioFile
	} catch (error) {
		console.warn('failed to copy media into the meeting:', entry.folder, error)
		return null
	}
}

/**
 * Append a finished transcription as a new variant of the meeting in `folder`. The meeting index,
 * the existing variants and the meeting row are left untouched apart from the new entry.
 */
export async function appendTranscriptVariant(input: AppendVariantInput): Promise<AppendVariantResult | null> {
	try {
		const entry = await ensureMeeting(input.folder)
		if (!entry) return null
		const index = await readMeetingIndex(input.folder)
		if (!index) return null
		const createdAt = input.createdAt ?? new Date()
		const id = newVariantId(createdAt)
		const audioFile = await meetingMedia(entry, input.sourcePath)
		const sourcePath = audioFile ? await pathApi.join(input.folder, audioFile) : input.sourcePath || index.sourcePath
		const variant: TranscriptVariant = {
			id,
			createdAt: createdAt.toISOString(),
			modelPath: input.modelPath ?? null,
			language: input.language,
			options: input.options,
			file: variantFileName(id),
		}
		const record: TranscriptRecord = {
			version: TRANSCRIPT_VERSION,
			name: input.name,
			sourcePath,
			createdAt: createdAt.toISOString(),
			language: input.language,
			modelPath: input.modelPath ?? null,
			segments: input.segments,
			...(audioFile ? { audioFile } : {}),
			...(input.speakerNames ? { speakerNames: input.speakerNames } : {}),
			...(input.speakerNameSources ? { speakerNameSources: input.speakerNameSources } : {}),
			...(input.speakerMemory ? { speakerMemory: input.speakerMemory } : {}),
			...(input.speakerEmbeddings ? { speakerEmbeddings: input.speakerEmbeddings } : {}),
			...(input.speakerExcerpts ? { speakerExcerpts: input.speakerExcerpts } : {}),
		}
		const variantsFolder = await pathApi.join(input.folder, MEETING_VARIANTS_FOLDER)
		await fs.mkdir(variantsFolder, { recursive: true })
		const recordPath = await pathApi.join(variantsFolder, variant.file)
		await writeRecordAtomic(recordPath, record)
		const nextIndex: MeetingIndex = {
			...index,
			name: input.name || index.name,
			sourcePath: sourcePath || index.sourcePath,
			variants: [...index.variants, variant],
			activeVariantId: id,
		}
		await writeMeetingIndex(input.folder, nextIndex)
		return { recordPath, mediaPath: sourcePath, index: nextIndex, variant }
	} catch (error) {
		console.warn('failed to append a transcript variant:', input.folder, error)
		return null
	}
}

async function removeExcerpts(variantPath: string) {
	try {
		const record = await readTranscript(variantPath)
		for (const excerpt of Object.values(record?.speakerExcerpts ?? {})) {
			try {
				await fs.remove(excerpt)
			} catch {
				/* the temp folder's own prune catches anything left behind */
			}
		}
	} catch {
		/* a missing record has no excerpts */
	}
}

/** Remove one variant; the meeting, its other variants and its audio always stay. */
export async function deleteMeetingVariant(folder: string, variantId: string): Promise<boolean> {
	try {
		const index = await readMeetingIndex(folder)
		const variant = index?.variants.find((candidate) => candidate.id === variantId)
		if (!index || !variant) return false
		const path = await variantRecordPath(folder, variant)
		await removeExcerpts(path)
		// An unavailable variant has no record file on disk; its index entry is what is being
		// deleted, so the removal succeeds rather than reporting a failure for a file that is
		// already gone.
		if (await fs.exists(path)) await fs.remove(path)
		const variants = index.variants.filter((candidate) => candidate.id !== variantId)
		// Deleting the last transcription leaves the recording: the folder, the media copy, the
		// device tracks and the video are the meeting, not the transcript.
		const stillActive = variants.some((candidate) => candidate.id === index.activeVariantId)
		const activeVariantId = stillActive ? index.activeVariantId : (newestVariant(variants)?.id ?? '')
		await writeMeetingIndex(folder, { ...index, variants, activeVariantId })
		return true
	} catch (error) {
		console.warn('failed to delete a transcript variant:', folder, error)
		return false
	}
}

/** Remove a meeting: its folder and every variant, plus the temp excerpts they referenced. */
export async function deleteMeeting(folder: string): Promise<boolean> {
	try {
		const index = await readMeetingIndex(folder)
		for (const variant of index?.variants ?? []) await removeExcerpts(await variantRecordPath(folder, variant))
		await fs.remove(folder, { recursive: true })
		return true
	} catch (error) {
		console.warn('failed to delete meeting:', folder, error)
		return false
	}
}

function keptStampOfStem(stem: string) {
	const match = stem.match(stampPattern)
	return match ? stem.slice(match.index) : `-${stamp(new Date())}`
}

/** Rename a meeting: the folder, the index and every variant record. */
export async function renameMeeting(folder: string, newName: string): Promise<MeetingEntry | null> {
	try {
		const index = await readMeetingIndex(folder)
		if (!index) return null
		const stem = toFileStem(newName)
		const oldFolderName = basename(folder)
		const keptStamp = keptStampOfStem(oldFolderName)
		const root = parentOf(folder)
		let renamedFolder = folder
		let folderName = oldFolderName

		if (`${stem}${keptStamp}` !== oldFolderName) {
			for (let attempt = 1; ; attempt += 1) {
				folderName = `${stem}${attempt === 1 ? '' : `-${attempt}`}${keptStamp}`
				const candidate = await pathApi.join(root, folderName)
				if (await fs.exists(candidate)) continue
				try {
					await fs.rename(folder, candidate)
					renamedFolder = candidate
					break
				} catch (error) {
					if (await fs.exists(candidate)) continue
					throw error
				}
			}
		}

		try {
			const oldPrefix = `${folder.replace(/[/\\]+$/, '')}/`
			for (const variant of index.variants) {
				const path = await variantRecordPath(renamedFolder, variant)
				// Raw, so fields this build does not know about (tracks, future metadata) survive.
				const record = await readRawRecord(path)
				if (!record) continue
				// A record whose playback path lived inside the old folder follows the rename.
				const previous = typeof record.sourcePath === 'string' ? record.sourcePath : ''
				const sourcePath = previous.startsWith(oldPrefix) ? await pathApi.join(renamedFolder, previous.slice(oldPrefix.length)) : previous
				await writeRecordAtomic(path, { ...record, name: stem, sourcePath })
			}
			const previousVideo = index.videoPath ?? ''
			const videoPath = previousVideo.startsWith(oldPrefix) ? await pathApi.join(renamedFolder, previousVideo.slice(oldPrefix.length)) : previousVideo
			const nextIndex = { ...index, name: stem, ...(videoPath ? { videoPath } : {}) }
			await writeMeetingIndex(renamedFolder, nextIndex)
			return entryFromIndex(renamedFolder, nextIndex)
		} catch (error) {
			if (renamedFolder !== folder) {
				try {
					await fs.rename(renamedFolder, folder)
				} catch (rollbackError) {
					console.error('failed to roll back meeting rename:', renamedFolder, rollbackError)
				}
			}
			throw error
		}
	} catch (error) {
		console.warn('failed to rename meeting:', folder, error)
		return null
	}
}

/**
 * Remove every meeting in the projects folder. Legacy flat saves are included; the folder itself
 * stays, so anything else the user keeps beside the store survives.
 */
export async function deleteAllMeetings(projectsPath?: string | null): Promise<{ deleted: number; failed: number }> {
	const meetings = await listMeetings(projectsPath)
	let deleted = 0
	for (const meeting of meetings) {
		if (await deleteMeeting(meeting.folder)) deleted++
	}
	// Unparsable flat saves were left in place by the migration; delete them as the old sweep did.
	const leftovers = await listTranscripts(projectsPath)
	for (const entry of leftovers) {
		try {
			await fs.remove(entry.path)
			deleted++
		} catch {
			/* reported below */
		}
	}
	return { deleted, failed: meetings.length + leftovers.length - deleted }
}

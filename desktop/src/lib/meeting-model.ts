/**
 * Pure meeting/variant model: identity, ids and index normalization. Kept apart from the fs work
 * so both the store that writes a new meeting and the one that migrates an old folder can share
 * exactly the same rules.
 */

/** Suffix of a saved transcript record, legacy and variant alike. */
export const TRANSCRIPT_EXTENSION = '.vibe.json'
export const MEETING_INDEX_FILENAME = 'meeting.json'
export const MEETING_VERSION = 1

/** One transcription of a meeting's audio. */
export interface TranscriptVariant {
	id: string
	/** ISO 8601 */
	createdAt: string
	modelPath: string | null
	language?: string
	/** The options the run used; kept as metadata so two runs are distinguishable. */
	options?: Record<string, unknown>
	/** File name inside the meeting's `transcripts/` folder. */
	file: string
	/** Whether the record file still exists; only filled in where the UI needs the answer. */
	available?: boolean
}

/** The durable meeting index written to `meeting.json`. */
export interface MeetingIndex {
	version: number
	id: string
	name: string
	sourcePath: string
	recordingId?: string
	/** Capture date, `yyyy-MM-dd`. */
	captureDate: string
	/**
	 * When the meeting itself was created (ISO). Fixed at creation and independent of its variants,
	 * so re-transcribing or deleting a transcription never reorders the list.
	 */
	createdAt: string
	/** The variant shown by default; empty when every transcription has been deleted. */
	activeVariantId: string
	variants: TranscriptVariant[]
	/**
	 * Absolute path of the meeting's recorded video, when one was captured. Optional and
	 * tolerated when absent: older indexes, and meetings with audio only, simply have none.
	 */
	videoPath?: string
	/** Set on a donor index whose variants now live in another meeting's folder. */
	mergedInto?: string
}

/** A meeting as the list and the right pane consume it. */
export interface MeetingEntry {
	id: string
	name: string
	folder: string
	sourcePath: string
	recordingId?: string
	captureDate: Date
	/** When the meeting was created, not when its newest transcription was made. */
	createdAt: Date
	activeVariantId: string
	variants: TranscriptVariant[]
	/** The meeting's recorded video, when one is stored beside it. */
	videoPath?: string
}

export interface MeetingTarget {
	folder: string
	id: string
	name: string
}

function pad(value: number, length = 2) {
	return String(value).padStart(length, '0')
}

function stamp(date: Date) {
	return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

function basename(path: string) {
	return path.split(/[/\\]/).pop() ?? path
}

function normalizeSource(path: string) {
	return path.replace(/\\/g, '/').replace(/\/+$/, '')
}

/** FNV-1a, stable across launches without a random seed. */
function identityHash(text: string) {
	let hash = 2166136261
	for (let index = 0; index < text.length; index += 1) {
		hash ^= text.charCodeAt(index)
		hash = Math.imul(hash, 16777619)
	}
	return (hash >>> 0).toString(16).padStart(8, '0')
}

/** The capture date of a record: the local calendar day it was created, as `yyyy-MM-dd`. */
export function captureDateOf(record: { createdAt?: string }): string {
	const iso = typeof record.createdAt === 'string' ? record.createdAt : new Date(0).toISOString()
	const date = new Date(iso)
	if (Number.isNaN(date.getTime())) return new Date(0).toISOString().slice(0, 10)
	// Local parts, not the UTC slice: a meeting recorded at 00:30 local time belongs to that day,
	// and a UTC slice would file it under the previous one in any zone ahead of UTC.
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** What makes two transcripts the same meeting. */
export function meetingIdentityKey(sourcePath: string, captureDate: string, recordingId?: string) {
	const source = recordingId ? `recording:${recordingId}` : normalizeSource(sourcePath)
	return `${source}|${captureDate.slice(0, 10)}`
}

export function meetingIdFor(sourcePath: string, captureDate: string, recordingId?: string) {
	return `meeting-${identityHash(meetingIdentityKey(sourcePath, captureDate, recordingId))}`
}

let variantCounter = 0
export function newVariantId(createdAt: Date) {
	variantCounter += 1
	return `${stamp(createdAt)}-${identityHash(`${createdAt.getTime()}-${variantCounter}-${Math.random()}`)}`
}

export function variantFileName(id: string) {
	return `${id}${TRANSCRIPT_EXTENSION}`
}

export function newestVariant(variants: readonly TranscriptVariant[]): TranscriptVariant | undefined {
	return [...variants].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0]
}

/** The first transcription ever made of the meeting; the best legacy birth time it has. */
export function oldestVariant(variants: readonly TranscriptVariant[]): TranscriptVariant | undefined {
	return [...variants].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))[0]
}

function isVariant(value: unknown): value is TranscriptVariant {
	if (typeof value !== 'object' || value === null) return false
	const candidate = value as Partial<TranscriptVariant>
	return (
		typeof candidate.id === 'string' &&
		candidate.id.length > 0 &&
		typeof candidate.file === 'string' &&
		candidate.file.length > 0 &&
		typeof candidate.createdAt === 'string'
	)
}

export function normalizeIndex(value: unknown): MeetingIndex | null {
	if (typeof value !== 'object' || value === null) return null
	const candidate = value as Partial<MeetingIndex>
	if (typeof candidate.name !== 'string' || !Array.isArray(candidate.variants)) return null
	const variants = candidate.variants.filter(isVariant).map((variant) => ({
		id: variant.id,
		createdAt: variant.createdAt,
		modelPath: typeof variant.modelPath === 'string' ? variant.modelPath : null,
		language: typeof variant.language === 'string' ? variant.language : undefined,
		options: typeof variant.options === 'object' && variant.options !== null ? (variant.options as Record<string, unknown>) : undefined,
		file: basename(variant.file),
	}))
	// A meeting outlives its transcriptions: an index with no variants is the recording alone.
	const activeVariantId =
		typeof candidate.activeVariantId === 'string' && variants.some((variant) => variant.id === candidate.activeVariantId)
			? candidate.activeVariantId
			: (newestVariant(variants)?.id ?? '')
	const captureDate = typeof candidate.captureDate === 'string' ? candidate.captureDate : new Date(0).toISOString().slice(0, 10)
	// Legacy indexes predate the meeting's own timestamp: the oldest transcription dates it.
	const createdAt =
		typeof candidate.createdAt === 'string' && candidate.createdAt ? candidate.createdAt : (oldestVariant(variants)?.createdAt ?? `${captureDate}T00:00:00`)
	return {
		version: typeof candidate.version === 'number' ? candidate.version : MEETING_VERSION,
		id: typeof candidate.id === 'string' && candidate.id ? candidate.id : meetingIdFor(candidate.sourcePath ?? '', candidate.captureDate ?? ''),
		name: candidate.name,
		sourcePath: typeof candidate.sourcePath === 'string' ? candidate.sourcePath : '',
		recordingId: typeof candidate.recordingId === 'string' ? candidate.recordingId : undefined,
		captureDate,
		createdAt,
		activeVariantId,
		variants,
		videoPath: typeof candidate.videoPath === 'string' && candidate.videoPath ? candidate.videoPath : undefined,
		mergedInto: typeof candidate.mergedInto === 'string' ? candidate.mergedInto : undefined,
	}
}

export function entryFromIndex(folder: string, index: MeetingIndex): MeetingEntry {
	const parsed = new Date(`${index.captureDate}T00:00:00`)
	const captureDate = Number.isNaN(parsed.getTime()) ? new Date(0) : parsed
	// The meeting's own creation time, never a variant's: appending or deleting a transcription
	// must not move the row. Only an index with neither a timestamp nor a capture date falls back.
	const parsedCreatedAt = index.createdAt ? new Date(index.createdAt) : null
	const createdAt = parsedCreatedAt && !Number.isNaN(parsedCreatedAt.getTime()) ? parsedCreatedAt : captureDate
	return {
		id: index.id,
		name: index.name,
		folder,
		sourcePath: index.sourcePath,
		recordingId: index.recordingId,
		captureDate,
		createdAt,
		activeVariantId: index.activeVariantId,
		variants: index.variants,
		videoPath: index.videoPath,
	}
}

/** The index a freshly saved single-variant meeting carries. */
export function indexForNewMeeting(name: string, sourcePath: string, record: { createdAt?: string }, variant: TranscriptVariant): MeetingIndex {
	const captureDate = captureDateOf(record)
	return {
		version: MEETING_VERSION,
		id: meetingIdFor(sourcePath, captureDate),
		name,
		sourcePath,
		captureDate,
		createdAt: typeof record.createdAt === 'string' && record.createdAt ? record.createdAt : new Date().toISOString(),
		activeVariantId: variant.id,
		variants: [variant],
	}
}

/** One day of the recents list: the label above its meetings. */
export interface MeetingDayGroup {
	/** `yyyy-MM-dd` in the person's own time zone, as the group heading shows it. */
	day: string
	entries: MeetingEntry[]
}

/** The local calendar day of a meeting's capture date, formatted `yyyy-MM-dd`. */
export function meetingDayKey(date: Date): string {
	const month = String(date.getMonth() + 1).padStart(2, '0')
	const day = String(date.getDate()).padStart(2, '0')
	return `${date.getFullYear()}-${month}-${day}`
}

/**
 * Split a sorted meeting list into day groups, preserving order. The list reaches this already
 * ordered (capture date, then creation time), so consecutive entries with the same day form one
 * group and no re-sorting can move a meeting between days.
 */
export function groupMeetingsByDay(entries: readonly MeetingEntry[]): MeetingDayGroup[] {
	const groups: MeetingDayGroup[] = []
	for (const entry of entries) {
		const day = meetingDayKey(entry.captureDate)
		const current = groups[groups.length - 1]
		if (current && current.day === day) current.entries.push(entry)
		else groups.push({ day, entries: [entry] })
	}
	return groups
}

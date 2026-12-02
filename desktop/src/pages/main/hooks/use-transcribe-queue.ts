import { invoke } from '@tauri-apps/api/core'
import { emit, listen, type UnlistenFn } from '@tauri-apps/api/event'
import * as webview from '@tauri-apps/api/webviewWindow'
import * as fs from '@tauri-apps/plugin-fs'
import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import successSound from '~/assets/success.mp3'
import { m } from '~/paraglide/messages.js'
import { diarizationFileFor, embeddingFileFor, vadFileFor } from '~/lib/catalog'
import * as config from '~/lib/config'
import { KEEP_AWAKE, startKeepAwake, stopKeepAwake } from '~/lib/keep-awake'
import { validPath } from '~/lib/media'
import { exportTranscript, sharedFolder, summarizeResults, tauriExportIo, type AutoExportResult } from '~/lib/auto-export'
import { openPath } from '~/lib/app'
import { notify } from '~/lib/notify'
import { autoProjectName } from '~/lib/project-name'
import { gpuOutOfMemoryBefore, rememberGpuOutOfMemory } from '~/lib/gpu-memory'
import { fatalRunError, isGpuOutOfMemory, isUserError } from '~/lib/server-errors'
import type { Segment, SpeakerNames, Transcript } from '~/lib/transcript'
import {
	acceptSpeaker,
	applyNamingPolicy,
	chooseSpeakerProfile,
	decodeEmbeddings,
	encodeEmbeddings,
	rejectSpeaker,
	rememberSpeaker,
	resetSpeakerDetermination,
	type NamingPolicyResult,
	type SpeakerMemory,
	type SpeakerNameSources,
	type SpeakerEmbeddings,
	type StoredSpeakerEmbeddings,
} from '~/lib/speaker-memory'
import { loadProfiles, saveProfiles } from '~/lib/speaker-profiles'
import { mergeSpeakerVoice } from '~/lib/speaker-merge'
import {
	isSaveTranscriptFailure,
	notifyTranscriptsChanged,
	renameTranscript,
	saveTranscript,
	TRANSCRIPTS_CHANGED_EVENT,
	updateTranscriptSegments,
	updateTranscriptSpeakers,
	updateTranscriptSummary,
	updateTranscriptThread,
	type AiThreadEntry,
	type TranscriptRecord,
	type TranscriptEntry,
} from '~/lib/transcripts-store'
import type { NamedPath, ProjectSource } from '~/lib/types'
import { ErrorModalContext } from '~/providers/error-modal'
import { hidesStableTimestamps, isModelFileUsable, withoutUnsupportedOptions } from '~/lib/model'
import { type Preference, usePreferenceProvider } from '~/providers/preference'
import {
	appendTranscriptVariant,
	deleteMeetingVariant,
	ensureMeeting,
	meetingMediaPath,
	readMeetingVariant,
	renameMeeting,
	resolveMeetingVariantAudio,
	variantRecordPath,
	type MeetingTarget,
	type TranscriptVariant,
} from '~/lib/meeting-store'

export type JobStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled'

/** One per-device recording track, resolved for playback next to the mix. */
export interface PlaybackTrack {
	/** Path relative to the project folder, e.g. `tracks/01-USB Mic.wav`. */
	file: string
	/** The device name the track was captured from. */
	name: string
	/** Absolute path the player can hand to `convertFileSrc`. */
	path: string
	/** The device disappeared mid-recording, so this track ends before the others. */
	truncated?: boolean
	/** Which side of the call it captured, when the record carries that. */
	role?: 'microphone' | 'system'
}

/** Join a project-relative track path onto its folder, keeping the folder's own separator. */
function joinPath(folder: string, file: string) {
	const separator = folder.includes('\\') && !folder.includes('/') ? '\\' : '/'
	return `${folder.replace(/[/\\]+$/, '')}${separator}${file.replace(/^[/\\]+/, '')}`
}

/** Recompose a job's playback paths after its project folder moved, keeping the stored file names. */
function moveTracks(tracks: PlaybackTrack[] | undefined, folder: string) {
	return tracks?.map((track) => ({ ...track, path: joinPath(folder, track.file) }))
}

/** The project folder a record lives in — a legacy record, or a variant under `transcripts/`. */
function projectFolderOf(recordPath: string) {
	const folder = recordPath.replace(/[/\\]+$/, '').replace(/[/\\][^/\\]+$/, '')
	return /(^|[/\\])transcripts$/.test(folder) ? folder.replace(/[/\\][^/\\]+$/, '') : folder
}

/**
 * Resolve the tracks stored beside a record into absolute playback paths. A record without tracks
 * (a newer variant of a meeting transcribed after the recording) resolves to undefined, and the
 * queue keeps the tracks it already knows for that meeting.
 */
export function playbackTracks(record: Pick<TranscriptRecord, 'tracks'> | null | undefined, folder: string | null | undefined): PlaybackTrack[] | undefined {
	if (!record?.tracks?.length || !folder) return undefined
	return record.tracks.map((track) => {
		// A record may carry a role written by a build that knows the capture side.
		const role = (track as unknown as { role?: unknown }).role
		return {
			file: track.file,
			name: track.name,
			path: joinPath(folder, track.file),
			...(track.truncated ? { truncated: true } : {}),
			...(role === 'microphone' || role === 'system' ? { role } : {}),
		}
	})
}

/**
 * The job that already represents a meeting (or, for a record without a meeting, the saved
 * record), so opening it again selects the live job instead of stacking an idle duplicate.
 */
export function findExistingJob(jobs: readonly Job[], meeting: MeetingTarget | undefined, savedPath: string) {
	return meeting ? jobs.find((job) => job.meeting?.folder === meeting.folder) : jobs.find((job) => job.savedPath === savedPath)
}

/**
 * The rows a new transcription clears: everything that is no longer working. Running and queued
 * jobs belong to the batch still in flight, so starting a new one never kills them.
 */
export function jobsAfterNewSession(jobs: readonly Job[]) {
	return jobs.filter((job) => job.status === 'running' || job.status === 'queued')
}

/** The default existence check behind `vanishedMeetingFolders`. */
async function meetingFolderExists(folder: string) {
	return fs.exists(folder)
}

/**
 * The folders of open meetings that no longer exist. A deleted meeting closes its view — the
 * row menu, Settings and a folder removed by hand all announce the deletion through the store
 * change, and a session must not stay open over media that is gone. A rename never matches:
 * the job's folder is updated before the change is announced. A check that itself fails is
 * not a deletion, so the folder is treated as still present.
 */
export async function vanishedMeetingFolders(folders: ReadonlySet<string>, exists: (folder: string) => Promise<boolean> = meetingFolderExists) {
	const gone: string[] = []
	for (const folder of folders) {
		try {
			if (!(await exists(folder))) gone.push(folder)
		} catch {
			/* a failed check is not a deletion; the view stays open */
		}
	}
	return gone
}

/** A finished run earns the completion sound and the focus grab only when it ended naturally. */
export function shouldCelebrate({ completedAny, aborted }: { completedAny: boolean; aborted: boolean }) {
	return completedAny && !aborted
}

/** One transcription input. `projectName` re-runs an existing project under the title it already has. */
export interface EnqueueItem extends NamedPath {
	/** Title of the project this input came from; used verbatim, without a source prefix. */
	projectName?: string
	/** Append the result to this meeting instead of creating a project of its own. */
	meeting?: MeetingTarget
	/** Per-run overrides; the queue falls back to the current preferences. */
	language?: string
	modelPath?: string | null
	options?: Record<string, unknown>
}

export interface Job {
	id: string
	name: string
	path: string
	/** Origin of this newly created project. */
	source?: ProjectSource
	status: JobStatus
	/** 0..100, only meaningful while running */
	progress: number
	segments: Segment[]
	error?: string
	/** wall clock seconds the transcription took */
	seconds?: number
	/** path of the .vibe.json this job was saved to / loaded from, when persisted */
	savedPath?: string
	/** true when the job was loaded from the store rather than transcribed in this session */
	hydrated?: boolean
	/** The meeting whose active variant this job shows; absent for a not-yet-saved run. */
	meeting?: MeetingTarget
	/** Every variant of that meeting, newest first as stored. */
	variants?: TranscriptVariant[]
	activeVariantId?: string
	/** The model and language this run uses (a re-run can differ from the preferences). */
	runModelPath?: string | null
	runLanguage?: string
	/**
	 * What the last started run actually used, stamped from the run's own snapshot.
	 * Display and persistence read these; `runModelPath`/`runLanguage` keep their
	 * "explicitly chosen for this run" meaning, so a retry picks up the live
	 * preference unless the run carries an explicit choice.
	 */
	lastRunModelPath?: string | null
	lastRunLanguage?: string
	runOptions?: Record<string, unknown>
	/** Per-device tracks stored beside the mix, offered by the player's track selector. */
	tracks?: PlaybackTrack[]
	/**
	 * A queued run of the transcript this job already shows. Completion appends its result as a
	 * variant of the same meeting instead of overwriting the transcript in place.
	 */
	rerun?: boolean
	/** Last AI summary of this transcript, when one was made. */
	summary?: string
	/** Questions asked about this transcript and their answers, oldest first. */
	thread?: AiThreadEntry[]
	/** Names the user gave the diarized speakers, by zero-based speaker index. */
	speakerNames?: SpeakerNames
	/** Where each name came from; a user-typed name is never overwritten. */
	speakerNameSources?: SpeakerNameSources
	/** Voice memory of this recording: confidence, proposal state, excerpt path. */
	speakerMemory?: SpeakerMemory
	/** Embeddings in the transcript record's compact form, for reopen and persistence. */
	speakerEmbeddings?: StoredSpeakerEmbeddings
	/** Excerpt WAV paths by speaker id; a pruned temp folder means "no excerpt". */
	speakerExcerpts?: Record<number, string>
	/** The save of this finished job was refused — shown in the queue row so it is not silent. */
	saveError?: string
	/** What auto-export did with this transcript, when it ran. */
	exported?: AutoExportResult
}

/** A run of two or more files: what batch users watch instead of the transcripts. */
export interface BatchProgress {
	total: number
	done: number
	startedAt: number
	/** Seconds per finished file so far, for the time estimate; null until one finished. */
	secondsPerFile: number | null
}

export interface BatchSummary {
	total: number
	seconds: number
	exported: number
	skipped: number
	fallback: number
	failed: number
	/** The one folder everything went to, when there is one. */
	folder: string | null
	/** Jobs whose export did not go as planned, for "Show details". */
	exceptions: { name: string; detail: string }[]
}

export interface TranscribeQueue {
	jobs: Job[]
	activeId: string | null
	selectedId: string | null
	selectedJob: Job | null
	running: boolean
	isAborting: boolean
	hasResults: boolean
	selectJob: (id: string) => void
	enqueue: (files: EnqueueItem[]) => void
	/** Transcribe the media already attached to a hydrated project with no transcript. */
	transcribeJob: (jobId: string) => void
	/**
	 * Show a transcript loaded from the store as a finished job. While a run is active the opened
	 * transcript joins the jobs still producing results instead of replacing them.
	 * `audioPath` is the media copy kept in the project folder, when it still has one; it becomes the
	 * job's path so the player keeps working after the original file moved away.
	 */
	hydrate: (
		record: TranscriptRecord,
		savedPath: string,
		audioPath?: string | null,
		source?: ProjectSource,
		meeting?: { target: MeetingTarget; variants: TranscriptVariant[]; activeVariantId: string },
	) => string | null
	/** Show another variant of the job's meeting; the job id and row stay put. */
	selectVariant: (jobId: string, variantId: string) => Promise<boolean>
	/** Remove one variant; the last one leaves the meeting as a recording ready to transcribe. */
	deleteVariant: (jobId: string, variantId: string) => Promise<boolean>
	/** Transcribe the meeting's audio again and append the result as a variant. */
	rerunMeeting: (jobId: string, choices: { modelPath: string | null; language: string; options?: Record<string, unknown> }) => Promise<boolean>
	/** Inline edit of one segment's text. Persists to the job's saved file when it has one. */
	updateSegmentText: (jobId: string, segmentIndex: number, text: string) => void
	/** Rename the visible project and its persisted record, when one exists. */
	renameJob: (jobId: string, name: string) => Promise<boolean>
	/** Update the visible title while the inline rename editor is open. */
	previewJobName: (jobId: string, name: string) => void
	/** Attach an AI summary to a job. Persists to the job's saved file when it has one. */
	setJobSummary: (jobId: string, summary: string) => void
	/** Replace the question-and-answer thread of a job. Persists like the summary. */
	setJobThread: (jobId: string, thread: AiThreadEntry[]) => void
	/** Name one diarized speaker; an empty name restores "Speaker N". Persists like the segment edits. */
	setSpeakerName: (jobId: string, speaker: number, name: string) => void
	/** Attribute one line to a speaker: a line diarization missed, or one it got wrong. */
	setSegmentSpeaker: (jobId: string, segmentIndex: number, speaker: number) => void
	/** Confirm the proposed name for a speaker; the profile link stays. */
	acceptSpeakerMatch: (jobId: string, speaker: number) => void
	/** Reject the proposal; the stored profile is untouched. */
	rejectSpeakerMatch: (jobId: string, speaker: number) => void
	/** Point a speaker at another profile from the candidate list. */
	chooseSpeakerProfileFor: (jobId: string, speaker: number, profileId: string) => Promise<void>
	/** Remember the speaker's voice under its current name, creating or extending a profile. */
	rememberVoice: (jobId: string, speaker: number) => Promise<boolean>
	/** Fold one diarized slot into another that matched the same profile. */
	mergeVoices: (jobId: string, from: number, into: number) => Promise<void>
	/** Re-run the speaker determination from the stored embeddings against the current profiles. */
	resetSpeakers: (jobId: string) => Promise<void>
	cancelCurrent: () => void
	/** Cancel one named job from the in-progress list, running or waiting. */
	cancelJob: (id: string) => void
	cancelAll: () => void
	/** Drop idle rows when a new transcription starts; running and queued work stays in the queue. */
	clearIdle: () => void
	/** Progress across a run of several files, null for a single file or when idle. */
	batch: BatchProgress | null
	/** The finished card's content, until dismissed. */
	batchSummary: BatchSummary | null
	dismissBatchSummary: () => void
	/** Finished jobs auto-export has not written yet: the count behind "Export all". */
	unexportedCount: number
	/** Export every finished job that has nothing written yet, with the current settings. */
	exportFinished: () => Promise<void>
}

let jobCounter = 0
function nextJobId() {
	jobCounter += 1
	return `job-${jobCounter}`
}

/**
 * Options shared by every file of a run (diarize / vad model paths). Stable timestamps survive in
 * settings after switching away from Whisper, but they are only sent to engines that accept them.
 */
export async function buildSharedOptions(preference: Preference) {
	const capabilities = preference.modelMetadata?.capabilities
	const stableTimestamps = preference.stableTimestampsEnabled && !hidesStableTimestamps(capabilities)
	const requiresVad = capabilities?.requires_vad ?? false
	const needsFolder = preference.diarizeEnabled || stableTimestamps || requiresVad
	const modelsFolder = needsFolder ? await invoke<string>('get_models_folder') : null
	// Only a bounded engine takes an explicit chunk bound; the server validates it too.
	const chunkSeconds =
		preference.chunkSeconds != null && capabilities?.max_input_seconds != null ? Math.min(preference.chunkSeconds, capabilities.max_input_seconds) : null
	// A preference can be on while the model is not on disk yet (it is the default, and the
	// download is a separate step); sending a missing path would fail the whole transcription.
	// Resolve the chosen catalog entry to a file and null it out when the check fails, so the
	// type itself carries the invariant and the spread below cannot send an unusable path.
	const diarizeModel = await resolveDiarizationModel(preference, modelsFolder)
	if (preference.diarizeEnabled && !diarizeModel) {
		// Running without speakers while the switch is on reads as a broken feature, so say why.
		toast.warning(m.diarizationMigratedOff(), { position: 'bottom-center' })
	}
	const embeddingModel = await resolveEmbeddingModel(preference, modelsFolder)
	// The selected VAD, like the diarization model: the entry's file, and nothing when it
	// is not on disk. Stable timestamps keep the Silero container they were built around.
	const vadModel = requiresVad ? await resolveVadModel(preference, modelsFolder) : stableTimestamps && modelsFolder ? `${modelsFolder}/${config.vadModelFilename}` : null
	const ffmpeg = preference.ffmpegOptions
	const wantsProcessing = Boolean(ffmpeg) && (ffmpeg.normalize_loudness || (ffmpeg.custom_command ?? '').trim().length > 0)
	return {
		...(wantsProcessing && ffmpeg ? { ffmpeg_options: { normalize_loudness: ffmpeg.normalize_loudness, custom_command: ffmpeg.custom_command } } : {}),
		...(diarizeModel ? { diarize_model: diarizeModel } : {}),
		...(embeddingModel ? { embedding_model: embeddingModel } : {}),
		...(vadModel ? { vad_model: vadModel } : {}),
		...(stableTimestamps ? { stable_timestamps: true } : {}),
		...(chunkSeconds != null ? { chunk_seconds: chunkSeconds } : {}),
	}
}

/**
 * The diarization file to send: the active catalog entry's preferred quant, or
 * null when the switch is off, no entry matches, or the file is not usable. An
 * unknown or missing id falls back to the default entry, which is the file
 * older builds always used.
 */
async function resolveDiarizationModel(preference: Preference, modelsFolder: string | null): Promise<string | null> {
	if (!preference.diarizeEnabled || !modelsFolder) return null
	const resolved = diarizationFileFor(preference.diarizationModelId)
	if (!resolved) return null
	const path = `${modelsFolder}/${resolved.file.filename}`
	return (await isModelFileUsable(path).catch(() => true)) ? path : null
}

/**
 * The VAD file to send for a model that requires one: the selected entry's
 * file when it is on disk, else nothing — the server then names the missing
 * model instead of a request carrying an unusable path.
 */
async function resolveVadModel(preference: Preference, modelsFolder: string | null): Promise<string | null> {
	if (!modelsFolder) return null
	const resolved = vadFileFor(preference.vadModelId)
	if (!resolved) return null
	const path = `${modelsFolder}/${resolved.file.filename}`
	return (await isModelFileUsable(path).catch(() => false)) ? path : null
}

/**
 * The speaker-embedding file to send, or null when voice memory is off, the
 * model is not installed, or the file fails its usability check. Absent means
 * the transcript simply has no embeddings — never a failed transcription.
 */
async function resolveEmbeddingModel(preference: Preference, modelsFolder: string | null): Promise<string | null> {
	if (!preference.voiceMemoryEnabled || !preference.diarizeEnabled || !modelsFolder) return null
	const resolved = embeddingFileFor(preference.embeddingModelId)
	if (!resolved) return null
	const path = `${modelsFolder}/${resolved.file.filename}`
	return (await isModelFileUsable(path).catch(() => true)) ? path : null
}

/** Reload the current model on the CPU. False when even that failed, so the original error stands. */
async function reloadOnCpu(preference: Preference): Promise<boolean> {
	try {
		await invoke('load_model', {
			modelPath: preference.modelPath,
			gpuDevice: preference.gpuDevice,
			noGpu: true,
			unloadTimeoutMinutes: preference.unloadTimeoutMinutes,
		})
		return true
	} catch (error) {
		console.error('reloading on the CPU after the GPU ran out of memory failed', error)
		return false
	}
}

function errorParts(error: unknown) {
	const object = typeof error === 'object' && error !== null ? (error as { code?: string; message?: string }) : null
	return { code: object?.code, message: object?.message || String(error) }
}

/** Re-read the live title after every rename so slow disk I/O can never restore a stale draft. */
export async function reconcileProjectName(
	initialName: string,
	saved: { recordPath: string; mediaPath: string },
	latestName: () => string | undefined,
	rename: (path: string, name: string) => Promise<TranscriptEntry | null> = renameTranscript,
	onRenamed?: (saved: { recordPath: string; mediaPath: string }) => void,
) {
	let current = saved
	let appliedName = initialName
	for (;;) {
		const desiredName = latestName()
		if (!desiredName || desiredName === appliedName) return current
		const renamed = await rename(current.recordPath, desiredName)
		if (!renamed) return current
		current = { recordPath: renamed.path, mediaPath: renamed.mediaPath ?? current.mediaPath }
		appliedName = desiredName
		onRenamed?.(current)
	}
}

/**
 * One sequential transcription queue: the model is loaded once, then every queued file runs
 * in order. Segments of the currently running file stream in live through `new_segment`.
 */
export function useTranscribeQueue(): TranscribeQueue {
	const preference = usePreferenceProvider()
	const preferenceRef = useRef(preference)
	const { setState: setErrorModal } = useContext(ErrorModalContext)

	const [jobs, setJobs] = useState<Job[]>([])
	const jobsRef = useRef<Job[]>([])
	const [activeId, setActiveId] = useState<string | null>(null)
	const activeIdRef = useRef<string | null>(null)
	const [selectedId, setSelectedId] = useState<string | null>(null)
	const selectedIdRef = useRef<string | null>(null)
	const pinnedRef = useRef(false)
	const [running, setRunning] = useState(false)
	const runningRef = useRef(false)
	const [isAborting, setIsAborting] = useState(false)
	const abortCurrentRef = useRef(false)
	const abortAllRef = useRef(false)
	const projectOperationsRef = useRef(new Map<string, Promise<unknown>>())
	/**
	 * Tracks seen for a meeting, keyed by its folder. A newer variant's record need not repeat
	 * them, so once known they stay available for the player and for later opens.
	 */
	const meetingTracksRef = useRef(new Map<string, PlaybackTrack[]>())

	useEffect(() => {
		preferenceRef.current = preference
	}, [preference])

	const commit = useCallback((next: Job[]) => {
		jobsRef.current = next
		setJobs(next)
	}, [])

	const patch = useCallback(
		(id: string, changes: Partial<Job>) => {
			commit(jobsRef.current.map((job) => (job.id === id ? { ...job, ...changes } : job)))
		},
		[commit],
	)

	const select = useCallback((id: string | null) => {
		selectedIdRef.current = id
		setSelectedId(id)
	}, [])

	const selectJob = useCallback(
		(id: string) => {
			pinnedRef.current = true
			select(id)
		},
		[select],
	)

	/**
	 * Close the open jobs of deleted meetings. The session returns to its empty state instead of
	 * showing a view whose media was removed; the player and the speaker excerpts unmount with the
	 * view, so no playback reference outlives the meeting.
	 */
	const closeMeetings = useCallback(
		(folders: ReadonlySet<string>) => {
			const before = jobsRef.current
			const remaining = before.filter((job) => !job.meeting || !folders.has(job.meeting.folder))
			if (remaining.length === before.length) return
			for (const folder of folders) meetingTracksRef.current.delete(folder)
			// The empty workspace is the point: nothing is auto-selected over it.
			pinnedRef.current = true
			commit(remaining)
			if (selectedIdRef.current && before.some((job) => job.id === selectedIdRef.current && job.meeting && folders.has(job.meeting.folder))) select(null)
		},
		[commit, select],
	)

	// Every deletion path — the row menu, "Delete all projects" in Settings, a folder removed by
	// hand — announces itself through the store change, which is where a deleted meeting's open
	// view closes.
	useEffect(() => {
		const onStoreChanged = () => {
			const folders = new Set(jobsRef.current.flatMap((job) => (job.meeting?.folder ? [job.meeting.folder] : [])))
			if (folders.size === 0) return
			void vanishedMeetingFolders(folders).then((gone) => {
				if (gone.length > 0) closeMeetings(new Set(gone))
			})
		}
		window.addEventListener(TRANSCRIPTS_CHANGED_EVENT, onStoreChanged)
		return () => window.removeEventListener(TRANSCRIPTS_CHANGED_EVENT, onStoreChanged)
	}, [closeMeetings])

	const serializeProjectOperation = useCallback(<T>(jobId: string, operation: () => Promise<T>): Promise<T> => {
		const previous = projectOperationsRef.current.get(jobId) ?? Promise.resolve()
		const current = previous.catch(() => undefined).then(operation)
		projectOperationsRef.current.set(jobId, current)
		void current.finally(() => {
			if (projectOperationsRef.current.get(jobId) === current) projectOperationsRef.current.delete(jobId)
		})
		return current
	}, [])

	/** Remember a meeting's tracks so a variant record that omits them still resolves. */
	const rememberTracks = useCallback((folder: string | undefined, tracks: PlaybackTrack[] | undefined) => {
		if (!folder || !tracks?.length) return
		meetingTracksRef.current.set(folder, tracks)
	}, [])

	/**
	 * Recover the tracks of a meeting whose active variant record does not carry them: newer
	 * variants store only the mix, while the meeting's original record holds the device tracks.
	 */
	const loadMeetingTracks = useCallback(
		async (jobId: string, folder: string, variants: TranscriptVariant[] | undefined) => {
			const known = meetingTracksRef.current.get(folder)
			if (known) {
				patch(jobId, { tracks: known })
				return
			}
			for (const variant of variants ?? []) {
				const record = await readMeetingVariant(folder, variant)
				const tracks = playbackTracks(record, folder)
				if (!tracks) continue
				rememberTracks(folder, tracks)
				patch(jobId, { tracks })
				return
			}
		},
		[patch, rememberTracks],
	)

	useEffect(() => {
		const unlisteners: Promise<UnlistenFn>[] = []

		unlisteners.push(
			listen<number>('transcribe_progress', ({ payload }) => {
				const id = activeIdRef.current
				if (id && payload >= 0 && payload <= 100) patch(id, { progress: payload })
			}),
		)
		unlisteners.push(
			listen<Segment>('new_segment', ({ payload }) => {
				const id = activeIdRef.current
				if (!id) return
				commit(jobsRef.current.map((job) => (job.id === id ? { ...job, segments: [...job.segments, payload] } : job)))
			}),
		)

		return () => {
			unlisteners.forEach((promise) => promise.then((unlisten) => unlisten()))
		}
	}, [commit, patch])

	const failPending = useCallback(
		(message: string) => {
			commit(jobsRef.current.map((job) => (job.status === 'queued' || job.status === 'running' ? { ...job, status: 'error', error: message } : job)))
		},
		[commit],
	)

	const [batch, setBatch] = useState<BatchProgress | null>(null)
	const [batchSummary, setBatchSummary] = useState<BatchSummary | null>(null)
	const runResultsRef = useRef<Map<string, AutoExportResult>>(new Map())

	/**
	 * Write a finished transcript in the auto-export formats. Never throws and never touches
	 * the job's status: the transcription succeeded whatever happens to the files.
	 */
	const autoExportJob = useCallback(
		async (job: Job, segments: Segment[]): Promise<AutoExportResult | null> => {
			const current = preferenceRef.current
			if (!current.autoExport.enabled || segments.length === 0) return null
			const result = await exportTranscript(
				{ name: job.name, path: job.path, segments, summary: job.summary, speakerNames: job.speakerNames },
				current.autoExport,
				{
					direction: current.textAreaDirection,
					theme: current.exportOptions.theme,
					showTimestamps: current.exportOptions.showTimestamps,
					showSpeakers: current.exportOptions.showSpeakers,
					speakerLabel: m.speakerPrefix(),
					labels: { transcript: m.exportTranscript(), summary: m.exportSummary() },
				},
				tauriExportIo(current.projectsPath),
				{ skipped: (names) => m.autoExportSkipped({ names }), fallback: m.autoExportFallback() },
			)
			patch(job.id, { exported: result })
			runResultsRef.current.set(job.id, result)
			return result
		},
		[patch],
	)

	/**
	 * Auto-save a finished job into the transcripts store. Fire-and-forget on purpose: persistence
	 * must never delay or break the queue. A save that was *refused* — a diarized record whose
	 * media copy could not be written — is the one failure that is not silent: the job keeps its
	 * transcript in the session and its row says the save failed.
	 */
	const persist = useCallback(
		(job: Job, segments: Segment[]) => {
			const current = preferenceRef.current
			if (segments.length === 0) return
			// Saving finished transcripts is optional for new projects, but a re-run of an existing
			// meeting is an explicit request: its result always lands as another variant.
			if (!job.meeting && !current.saveTranscripts) return

			/** A refused save stays visible: the row keeps the transcript and names the failure. */
			const reportRefusal = () => {
				patch(job.id, { saveError: m.mediaCopySaveFailed() })
				toast.error(m.mediaCopySaveFailed(), { description: m.mediaCopySaveFailedDescription(), position: 'bottom-center' })
			}

			const latest = jobsRef.current.find((candidate) => candidate.id === job.id) ?? job
			// The run's own stamps, set when the run started: the saved variant must record
			// what the run actually used, not whatever is selected now that it finished.
			// A stamped null ("no model") is a value, not "never stamped": only an
			// undefined stamp falls through — the record's own values, then the preference.
			const runLanguage = latest.lastRunLanguage !== undefined ? latest.lastRunLanguage : (latest.runLanguage ?? current.modelOptions.lang)
			const runModelPath = latest.lastRunModelPath !== undefined ? latest.lastRunModelPath : (latest.runModelPath ?? current.modelPath)
			const speakerState = {
				speakerNames: latest.speakerNames,
				speakerNameSources: latest.speakerNameSources,
				speakerMemory: latest.speakerMemory,
				speakerEmbeddings: latest.speakerEmbeddings,
				speakerExcerpts: latest.speakerExcerpts,
			}

			/** Follow a rename made while the write was in flight, then announce the new row. */
			const reconcileMeeting = (folder: string, variantId: string, mediaFallback: string) =>
				serializeProjectOperation(job.id, async () => {
					let currentFolder = folder
					let currentVariantId = variantId
					let applied = job.name
					for (;;) {
						const desired = jobsRef.current.find((candidate) => candidate.id === job.id)?.name
						if (!desired || desired === applied) break
						const renamed = await renameMeeting(currentFolder, desired)
						if (!renamed) break
						applied = desired
						currentFolder = renamed.folder
						const variant = renamed.variants.find((candidate) => candidate.id === currentVariantId) ?? renamed.variants[0]
						if (!variant) break
						currentVariantId = variant.id
						const movedTracks = moveTracks(jobsRef.current.find((candidate) => candidate.id === job.id)?.tracks, currentFolder)
						if (movedTracks) {
							meetingTracksRef.current.delete(folder)
							meetingTracksRef.current.set(currentFolder, movedTracks)
						}
						patch(job.id, {
							name: desired,
							savedPath: await variantRecordPath(currentFolder, variant),
							path: (await resolveMeetingVariantAudio(currentFolder, variant)) ?? mediaFallback,
							meeting: { folder: currentFolder, id: renamed.id, name: desired },
							variants: renamed.variants,
							activeVariantId: variant.id,
							...(movedTracks ? { tracks: movedTracks } : {}),
						})
					}
					notifyTranscriptsChanged()
				})

			const meeting = job.meeting
			if (meeting) {
				// A re-run: append a variant and leave the meeting row and its other variants alone.
				void appendTranscriptVariant({
					folder: meeting.folder,
					name: job.name,
					sourcePath: job.path,
					segments,
					language: runLanguage,
					modelPath: runModelPath,
					options: job.runOptions,
					...speakerState,
				}).then((saved) => {
					if (!saved) return
					patch(job.id, {
						savedPath: saved.recordPath,
						path: saved.mediaPath,
						activeVariantId: saved.variant.id,
						variants: saved.index.variants,
						rerun: false,
					})
					notifyTranscriptsChanged()
				})
				return
			}

			void saveTranscript({
				name: job.name,
				sourcePath: job.path,
				projectsPath: current.projectsPath,
				moveSourceMedia: job.source === 'record' || job.source === 'url',
				segments,
				language: runLanguage,
				modelPath: runModelPath,
				...speakerState,
			}).then((saved) => {
				if (!saved) return
				if (isSaveTranscriptFailure(saved)) {
					reportRefusal()
					return
				}
				// Vibe-owned staging media may be gone now; switch playback to the durable project copy
				// immediately, before any slower title reconciliation.
				patch(job.id, { savedPath: saved.recordPath, path: saved.mediaPath, activeVariantId: saved.variantId })
				void ensureMeeting(saved.meetingFolder).then((meeting) => {
					if (!meeting) return
					patch(job.id, {
						meeting: { folder: meeting.folder, id: meeting.id, name: job.name },
						variants: meeting.variants,
						activeVariantId: saved.variantId,
					})
				})
				void reconcileMeeting(saved.meetingFolder, saved.variantId, saved.mediaPath)
			})
		},
		[patch, serializeProjectOperation],
	)

	const runLoop = useCallback(async () => {
		if (runningRef.current) return
		runningRef.current = true
		setRunning(true)
		abortAllRef.current = false
		setIsAborting(false)
		startKeepAwake(KEEP_AWAKE.queue)
		let completedAny = false
		// True when the last file this run touched was cancelled, or the whole run was aborted.
		let aborted = false
		const runStartedAt = Date.now()
		const runTotal = jobsRef.current.filter((job) => job.status === 'queued').length
		const runIds = new Set(jobsRef.current.filter((job) => job.status === 'queued').map((job) => job.id))
		let runDone = 0
		let runSeconds = 0
		runResultsRef.current = new Map()
		if (runTotal > 1) {
			setBatchSummary(null)
			setBatch({ total: runTotal, done: 0, startedAt: runStartedAt, secondsPerFile: null })
		}

		try {
			const current = preferenceRef.current
			// A meeting re-run carries its own model; the preference only has to answer when the
			// run does not.
			const initialModel = current.modelPath ?? jobsRef.current.find((job) => job.status === 'queued' && job.runModelPath)?.runModelPath ?? null
			if (!initialModel) {
				failPending(m.noModelSelected())
				toast.error(m.noModelSelected(), { position: 'bottom-center' })
				return
			}

			// Once the GPU runs out of memory the rest of the run stays on the CPU, and so does
			// this model on every later launch: a loaded model that fits can still overflow once
			// the working buffers of a long file or diarization arrive.
			let onCpu = current.noGpu || gpuOutOfMemoryBefore(initialModel)
			let loadedModelPath = initialModel
			let shared: Record<string, unknown>
			try {
				const loadResult = await invoke<string>('load_model', {
					modelPath: initialModel,
					gpuDevice: current.gpuDevice,
					noGpu: onCpu,
					unloadTimeoutMinutes: current.unloadTimeoutMinutes,
				})
				if (loadResult === 'gpu_fallback') toast.warning(m.gpuFallbackToCpu(), { position: 'bottom-center', duration: 8000 })
				shared = await buildSharedOptions(current)
			} catch (error) {
				const { message } = errorParts(error)
				failPending(message)
				setErrorModal?.({ log: message, open: true })
				return
			}

			while (!abortAllRef.current) {
				const next = jobsRef.current.find((job) => job.status === 'queued')
				if (!next) break

				activeIdRef.current = next.id
				setActiveId(next.id)
				if (!pinnedRef.current) select(next.id)
				const startedAt = performance.now()
				const jobModelPath = next.runModelPath ?? current.modelPath
				const jobLanguage = next.runLanguage ?? current.modelOptions.lang
				// Stamp the run's own model and language the moment it starts — into the
				// lastRun fields, not the per-run override fields: the in-progress row and
				// the persisted variant read these, while a retry without an explicit
				// choice still picks up the live preference. A null selection with a model
				// already loaded stamps that model: `transcribe` reuses it.
				patch(next.id, {
					status: 'running',
					progress: 0,
					segments: [],
					error: undefined,
					lastRunModelPath: jobModelPath ?? loadedModelPath,
					lastRunLanguage: jobLanguage,
				})
				abortCurrentRef.current = false

				try {
					// A re-run may name its own model. Load it once, when the queue moves on to that job.
					if (jobModelPath && jobModelPath !== loadedModelPath) {
						await invoke<string>('load_model', {
							modelPath: jobModelPath,
							gpuDevice: current.gpuDevice,
							noGpu: onCpu,
							unloadTimeoutMinutes: current.unloadTimeoutMinutes,
						})
						loadedModelPath = jobModelPath
					}
					// A model other than the preferred one has no metadata here, so send only the
					// options every engine shares rather than whisper-only decoding knobs.
					const perRunModel = Boolean(next.runModelPath && next.runModelPath !== current.modelPath)
					const translate = next.runOptions?.translate
					const perRunOptions = typeof translate === 'boolean' ? { translate } : {}
					const modelOptions = perRunModel
						? { lang: next.runLanguage ?? current.modelOptions.lang, ...perRunOptions }
						: { ...current.modelOptions, ...(next.runLanguage ? { lang: next.runLanguage } : {}), ...perRunOptions }
					const result = await invoke<Transcript>('transcribe', {
						options: {
							path: next.path,
							...withoutUnsupportedOptions(modelOptions, perRunModel ? null : current.modelMetadata?.capabilities),
							...shared,
						},
					})
					const seconds = Math.round((performance.now() - startedAt) / 1000)
					let speakerPatch: Partial<Job> = {}
					if (result.speaker_embeddings && Object.keys(result.speaker_embeddings).length > 0) {
						const storedEmbeddings = encodeEmbeddings(result.speaker_embeddings as unknown as SpeakerEmbeddings)
						const profiles = await loadProfiles()
						const policy = applyNamingPolicy({
							embeddings: decodeEmbeddings(storedEmbeddings),
							excerpts: result.speaker_excerpts,
							profiles: profiles.profiles,
							names: next.speakerNames,
							nameSources: next.speakerNameSources,
							memory: next.speakerMemory,
							// Read the live preference: a threshold changed in Settings applies to the
							// next file in this batch, not only after a restart.
							thresholds: {
								autoNameAt: preferenceRef.current.autoNameAt,
								askAt: preferenceRef.current.askAt,
							},
							modelId: preferenceRef.current.embeddingModelId,
						})
						speakerPatch = {
							speakerNames: policy.names,
							speakerNameSources: policy.nameSources,
							speakerMemory: policy.memory,
							speakerEmbeddings: storedEmbeddings,
							speakerExcerpts: result.speaker_excerpts,
						}
					}
					patch(next.id, { status: 'done', progress: 100, segments: result.segments, seconds, ...speakerPatch })
					completedAny = true
					aborted = false
					runDone += 1
					runSeconds += seconds
					if (runTotal > 1) setBatch({ total: runTotal, done: runDone, startedAt: runStartedAt, secondsPerFile: runSeconds / runDone })
					if (next.savedPath && !next.rerun) {
						// Renaming a project is asynchronous. Serialize the transcript write behind it and
						// re-read the live path so completion can never target the folder's old name.
						void serializeProjectOperation(next.id, async () => {
							const savedPath = jobsRef.current.find((candidate) => candidate.id === next.id)?.savedPath
							// The record's model and language follow the run that produced the segments:
							// the stamp carries the run's own values (a loaded model when the selection
							// was empty), not whatever the record said before this transcription.
							const stamped = jobsRef.current.find((candidate) => candidate.id === next.id)
							const run =
								savedPath && stamped?.lastRunLanguage !== undefined
									? { language: stamped.lastRunLanguage, modelPath: stamped.lastRunModelPath ?? null }
									: undefined
							if (savedPath && (await updateTranscriptSegments(savedPath, result.segments, run))) notifyTranscriptsChanged()
						})
					} else {
						// A new project, or a re-run of this one: `persist` appends a variant and keeps
						// the meeting's other variants untouched.
						persist(next, result.segments)
					}
					if (!abortCurrentRef.current && !abortAllRef.current) void autoExportJob(next, result.segments)
				} catch (error) {
					if (abortCurrentRef.current || abortAllRef.current) {
						aborted = true
						patch(next.id, { status: 'cancelled', progress: 0 })
					} else {
						const { code, message } = errorParts(error)
						if (!onCpu && jobModelPath && isGpuOutOfMemory(code, message) && (await reloadOnCpu({ ...current, modelPath: jobModelPath }))) {
							onCpu = true
							rememberGpuOutOfMemory(jobModelPath)
							toast.warning(m.gpuFallbackToCpu(), { position: 'bottom-center', duration: 8000 })
							// Back to the queue for one more try; on the CPU an overflow is the plain error.
							patch(next.id, { status: 'queued', progress: 0 })
							continue
						}
						patch(next.id, { status: 'error', progress: 0, error: message })
						const userError = Boolean(code && isUserError(code))
						if (userError) {
							toast.error(`${m.error()}: ${message}`, { position: 'bottom-center' })
						} else {
							setErrorModal?.({ log: message, open: true })
							// A dead sidecar or an unloaded model fails every following file the same way.
							const fatal = fatalRunError(code, message)
							if (fatal) {
								toast.error(fatal === 'no_model' ? m.noModelLoadedBatchStopped() : m.transcribeEngineStoppedBatchStopped(), {
									position: 'bottom-center',
								})
								failPending(message)
								break
							}
						}
					}
				} finally {
					abortCurrentRef.current = false
					setIsAborting(false)
				}
			}

			if (abortAllRef.current) {
				commit(jobsRef.current.map((job) => (job.status === 'queued' ? { ...job, status: 'cancelled' } : job)))
			}
		} finally {
			stopKeepAwake(KEEP_AWAKE.queue)
			activeIdRef.current = null
			setActiveId(null)
			runningRef.current = false
			setRunning(false)
			setIsAborting(false)

			setBatch(null)
			if (completedAny && runTotal > 1) {
				// Export results may still be landing; wait for the ones this run started.
				await new Promise((resolve) => setTimeout(resolve, 50))
				const results = [...runIds].map((id) => runResultsRef.current.get(id)).filter((r): r is AutoExportResult => Boolean(r))
				const counts = summarizeResults(results)
				const summary: BatchSummary = {
					total: runTotal,
					seconds: Math.round((Date.now() - runStartedAt) / 1000),
					...counts,
					folder: sharedFolder(results),
					exceptions: jobsRef.current
						.filter((job) => runIds.has(job.id) && job.exported && job.exported.status !== 'exported')
						.map((job) => ({ name: job.name, detail: job.exported?.detail ?? job.exported?.status ?? '' })),
				}
				setBatchSummary(summary)
				const exportedLine = preferenceRef.current.autoExport.enabled
					? m.batchFinishedExported({ count: String(counts.exported + counts.fallback) })
					: m.batchFinishedFiles({ count: String(runDone) })
				void notify(m.batchFinishedTitle(), exportedLine)
			}
			// A run that was aborted — a cancelled last file, "Cancel all", or "New transcription" —
			// must not play the completion sound or steal focus, even when an earlier file finished.
			if (shouldCelebrate({ completedAny, aborted: aborted || abortAllRef.current || abortCurrentRef.current })) {
				const finished = preferenceRef.current
				if (finished.soundOnFinish) new Audio(successSound).play()
				if (finished.focusOnFinish) {
					webview.getCurrentWebviewWindow().unminimize()
					webview.getCurrentWebviewWindow().setFocus()
				}
			}

			// A file enqueued while the loop was winding down would otherwise stay queued forever.
			if (!abortAllRef.current && jobsRef.current.some((job) => job.status === 'queued')) void runLoop()
		}
	}, [autoExportJob, commit, failPending, patch, persist, select, serializeProjectOperation, setErrorModal])

	const unexportedCount = jobs.filter((job) => job.status === 'done' && job.segments.length > 0 && !job.exported).length

	/** "Export all": catch up every finished job with nothing written, with the current settings. */
	const exportFinished = useCallback(async () => {
		const pending = jobsRef.current.filter((job) => job.status === 'done' && job.segments.length > 0 && !job.exported)
		const results: AutoExportResult[] = []
		for (const job of pending) {
			const result = await autoExportJob(job, job.segments)
			if (result) results.push(result)
		}
		if (results.length === 0) return
		const counts = summarizeResults(results)
		const folder = sharedFolder(results)
		toast.success(m.batchFinishedExported({ count: String(counts.exported + counts.fallback) }), {
			position: 'bottom-center',
			...(folder ? { action: { label: m.openFolder(), onClick: () => void openPath({ name: '', path: folder }) } } : {}),
		})
	}, [autoExportJob])

	const dismissBatchSummary = useCallback(() => setBatchSummary(null), [])

	const transcribeJob = useCallback(
		(jobId: string) => {
			const job = jobsRef.current.find((candidate) => candidate.id === jobId)
			if (
				!job?.hydrated ||
				!job.path ||
				(!job.savedPath && !job.meeting) ||
				!['done', 'error', 'cancelled'].includes(job.status) ||
				job.segments.length > 0
			)
				return
			pinnedRef.current = true
			// A retry keeps an explicit per-run choice but drops the previous run's
			// stamps: the row shows nothing until the new run starts, and the run itself
			// resolves model and language from the live preference.
			commit(
				jobsRef.current.map((candidate) =>
					candidate.id === jobId
						? { ...candidate, status: 'queued', progress: 0, error: undefined, lastRunModelPath: undefined, lastRunLanguage: undefined }
						: candidate,
				),
			)
			select(jobId)
			void runLoop()
		},
		[commit, runLoop, select],
	)

	const enqueue = useCallback(
		(files: EnqueueItem[]) => {
			const accepted = files.filter((file) => validPath(file.path.toLowerCase()))
			if (accepted.length === 0) {
				if (files.length > 0) toast.error(m.supportsFormats(), { position: 'bottom-center' })
				return
			}

			const created: Job[] = accepted.map((file) => ({
				id: nextJobId(),
				// A re-transcribed project keeps its own title: prefixing it again would grow
				// "File-multi" into "File-File-multi" on every run.
				name: file.projectName ?? autoProjectName(file.name, file.source ?? 'file'),
				path: file.path,
				source: file.source ?? 'file',
				status: 'queued',
				progress: 0,
				segments: [],
				...(file.meeting ? { meeting: file.meeting } : {}),
				...(file.language ? { runLanguage: file.language } : {}),
				...(file.modelPath ? { runModelPath: file.modelPath } : {}),
				...(file.options ? { runOptions: file.options } : {}),
			}))
			commit([...jobsRef.current, ...created])
			if (!selectedIdRef.current) select(created[0].id)
			void runLoop()
		},
		[commit, runLoop, select],
	)

	/**
	 * Re-run the naming policy for a job that carries stored embeddings. Opening
	 * a transcript is when a changed threshold, a new profile, or a deleted one
	 * takes effect — and a name the user typed is never touched.
	 */
	const reapplyVoiceMemory = useCallback(
		async (jobId: string) => {
			const job = jobsRef.current.find((candidate) => candidate.id === jobId)
			if (!job?.speakerEmbeddings) return
			const preference = preferenceRef.current
			const profiles = await loadProfiles()
			const policy = applyNamingPolicy({
				embeddings: decodeEmbeddings(job.speakerEmbeddings),
				excerpts: job.speakerExcerpts,
				profiles: profiles.profiles,
				names: job.speakerNames,
				nameSources: job.speakerNameSources,
				memory: job.speakerMemory,
				thresholds: { autoNameAt: preference.autoNameAt, askAt: preference.askAt },
				modelId: preference.embeddingModelId,
			})
			commit(
				jobsRef.current.map((candidate) =>
					candidate.id === jobId
						? {
								...candidate,
								speakerNames: policy.names,
								speakerNameSources: policy.nameSources,
								speakerMemory: policy.memory,
							}
						: candidate,
				),
			)
			if (job.savedPath) {
				void updateTranscriptSpeakers(job.savedPath, {
					speakerNames: policy.names,
					speakerNameSources: policy.nameSources,
					speakerMemory: policy.memory,
					speakerEmbeddings: job.speakerEmbeddings,
					speakerExcerpts: job.speakerExcerpts,
				})
			}
		},
		[commit],
	)

	/**
	 * Load a saved transcript as the whole session: one finished job the done view can render.
	 *
	 * Opening a meeting that already has a job selects that job instead of adding a second one:
	 * a running or queued transcription keeps showing its own progress, and navigating between
	 * meetings can never leave a duplicate "idle" copy beside the work still in flight.
	 */
	const hydrate = useCallback(
		(
			record: TranscriptRecord,
			savedPath: string,
			audioPath?: string | null,
			source?: ProjectSource,
			meeting?: { target: MeetingTarget; variants: TranscriptVariant[]; activeVariantId: string },
		) => {
			const folder = meeting?.target.folder ?? projectFolderOf(savedPath)
			const tracks = playbackTracks(record, folder)
			rememberTracks(folder, tracks)

			const existing = findExistingJob(jobsRef.current, meeting?.target, savedPath)
			if (existing) {
				pinnedRef.current = true
				const live = existing.status === 'running' || existing.status === 'queued'
				if (live) {
					// The run owns its segments, progress and model choice; only refresh what it cannot
					// have written yet (the meeting metadata and the tracks beside the mix).
					patch(existing.id, {
						...(meeting ? { meeting: meeting.target, variants: meeting.variants } : {}),
						...(tracks ? { tracks } : {}),
					})
				} else {
					patch(existing.id, {
						name: record.name,
						// The project folder's own copy of the media, else the original path it came from.
						path: audioPath || record.sourcePath,
						status: 'done',
						progress: 100,
						segments: record.segments,
						savedPath,
						hydrated: true,
						source: source ?? existing.source,
						summary: record.summary,
						thread: record.thread,
						speakerNames: record.speakerNames,
						speakerNameSources: record.speakerNameSources,
						speakerMemory: record.speakerMemory,
						speakerEmbeddings: record.speakerEmbeddings,
						speakerExcerpts: record.speakerExcerpts,
						...(meeting
							? {
									meeting: meeting.target,
									variants: meeting.variants,
									activeVariantId: meeting.activeVariantId,
									lastRunLanguage: record.language,
									lastRunModelPath: record.modelPath,
								}
							: {}),
						...(tracks ? { tracks } : {}),
					})
				}
				select(existing.id)
				if (!tracks && meeting) void loadMeetingTracks(existing.id, meeting.target.folder, meeting.variants)
				// A live run keeps its own speaker state; only an opened transcript is re-evaluated.
				if (!live && record.speakerEmbeddings) void reapplyVoiceMemory(existing.id)
				return existing.id
			}

			// Opening a transcript while a run is active is a read, not a cancel: the jobs this
			// session owns, and anything still producing results, stay in the queue while the
			// opened transcript joins them. With nothing in flight it becomes the whole session.
			const active = jobsRef.current.filter((candidate) => !candidate.hydrated || candidate.status === 'running' || candidate.status === 'queued')
			const id = nextJobId()
			const job: Job = {
				id,
				name: record.name,
				// The project folder's own copy of the media, else the original path it came from.
				path: audioPath || record.sourcePath,
				source,
				status: 'done',
				progress: 100,
				segments: record.segments,
				savedPath,
				hydrated: true,
				summary: record.summary,
				thread: record.thread,
				speakerNames: record.speakerNames,
				speakerNameSources: record.speakerNameSources,
				speakerMemory: record.speakerMemory,
				speakerEmbeddings: record.speakerEmbeddings,
				speakerExcerpts: record.speakerExcerpts,
				...(tracks ? { tracks } : {}),
				...(meeting
					? {
							meeting: meeting.target,
							variants: meeting.variants,
							activeVariantId: meeting.activeVariantId,
							lastRunLanguage: record.language,
							lastRunModelPath: record.modelPath,
						}
					: {}),
			}
			pinnedRef.current = true
			commit(active.length > 0 ? [...active, job] : [job])
			select(job.id)
			if (!tracks && meeting) void loadMeetingTracks(job.id, meeting.target.folder, meeting.variants)
			// Re-evaluate the proposals with the current profiles and thresholds: opening a
			// transcript is the moment a changed threshold takes effect.
			if (record.speakerEmbeddings) void reapplyVoiceMemory(job.id)
			return id
		},
		[commit, loadMeetingTracks, patch, reapplyVoiceMemory, rememberTracks, select],
	)

	/** Swap the visible transcript for another variant of the same meeting. */
	const selectVariant = useCallback(
		async (jobId: string, variantId: string) => {
			const job = jobsRef.current.find((candidate) => candidate.id === jobId)
			const variant = job?.meeting ? job.variants?.find((candidate) => candidate.id === variantId) : undefined
			if (!job?.meeting || !variant) return false
			const record = await readMeetingVariant(job.meeting.folder, variant)
			if (!record) return false
			const tracks = playbackTracks(record, job.meeting.folder)
			rememberTracks(job.meeting.folder, tracks)
			patch(jobId, {
				segments: record.segments,
				savedPath: await variantRecordPath(job.meeting.folder, variant),
				activeVariantId: variant.id,
				summary: record.summary,
				thread: record.thread,
				speakerNames: record.speakerNames,
				speakerNameSources: record.speakerNameSources,
				speakerMemory: record.speakerMemory,
				speakerEmbeddings: record.speakerEmbeddings,
				speakerExcerpts: record.speakerExcerpts,
				lastRunLanguage: record.language,
				lastRunModelPath: record.modelPath,
				// A variant made after the recording stores only the mix; the meeting's tracks
				// stay in the selector and are recovered from the first record when needed.
				...(tracks ? { tracks } : {}),
			})
			if (!tracks && !job.tracks) void loadMeetingTracks(jobId, job.meeting.folder, job.variants)
			if (record.speakerEmbeddings) void reapplyVoiceMemory(jobId)
			return true
		},
		[loadMeetingTracks, patch, reapplyVoiceMemory, rememberTracks],
	)

	/** Delete one variant; the last one leaves the meeting as a recording ready to transcribe. */
	const deleteVariant = useCallback(
		async (jobId: string, variantId: string) => {
			const job = jobsRef.current.find((candidate) => candidate.id === jobId)
			if (!job?.meeting) return false
			const folder = job.meeting.folder
			// A variant removal deletes only the variant's record file: the meeting's media stays,
			// so the open playback must not be torn down — a released audio element never
			// re-attaches its source, and the meeting it belongs to is still right there.
			if (!(await deleteMeetingVariant(folder, variantId))) return false
			const meeting = await ensureMeeting(folder)
			if (!meeting) {
				commit(jobsRef.current.filter((candidate) => candidate.id !== jobId))
				if (selectedIdRef.current === jobId) select(jobsRef.current.find((candidate) => candidate.id !== jobId)?.id ?? null)
				notifyTranscriptsChanged()
				return true
			}
			if (meeting.variants.length === 0) {
				// The recording outlived its transcription: clear the pane back to "recording ready"
				// so the same meeting can be transcribed again from the audio it still holds.
				const audio = await meetingMediaPath(meeting.folder)
				patch(jobId, {
					meeting: { folder: meeting.folder, id: meeting.id, name: meeting.name },
					variants: [],
					activeVariantId: '',
					segments: [],
					savedPath: undefined,
					path: audio ?? job.path,
					status: 'done',
					progress: 100,
					seconds: undefined,
					error: undefined,
					summary: undefined,
					thread: undefined,
					speakerNames: undefined,
					speakerNameSources: undefined,
					speakerMemory: undefined,
					speakerEmbeddings: undefined,
					speakerExcerpts: undefined,
					runLanguage: undefined,
					runModelPath: undefined,
					lastRunLanguage: undefined,
					lastRunModelPath: undefined,
					runOptions: undefined,
					exported: undefined,
				})
				notifyTranscriptsChanged()
				return true
			}
			patch(jobId, {
				meeting: { folder: meeting.folder, id: meeting.id, name: meeting.name },
				variants: meeting.variants,
				activeVariantId: meeting.activeVariantId,
			})
			if (meeting.activeVariantId !== job.activeVariantId) await selectVariant(jobId, meeting.activeVariantId)
			notifyTranscriptsChanged()
			return true
		},
		[commit, patch, select, selectVariant],
	)

	/**
	 * Run the meeting's audio again and append the result as a variant. The run reuses this job
	 * instead of adding a row: the transcript itself shows its progress, and the variants bar
	 * updates when the result lands. Nothing else in the queue is touched.
	 */
	const rerunMeeting = useCallback(
		async (jobId: string, choices: { modelPath: string | null; language: string; options?: Record<string, unknown> }) => {
			const job = jobsRef.current.find((candidate) => candidate.id === jobId)
			const meeting = job?.meeting
			if (!job || !meeting) return false
			// One run per meeting at a time: a second start while this transcript is queued or
			// running, or while another copy of the same meeting is on the move, is a no-op.
			const busy = jobsRef.current.some(
				(candidate) => (candidate.status === 'running' || candidate.status === 'queued') && candidate.meeting?.folder === meeting.folder,
			)
			if (busy) return false
			const active = job.variants?.find((variant) => variant.id === job.activeVariantId) ?? job.variants?.[0]
			const source = (active && (await resolveMeetingVariantAudio(meeting.folder, active))) || job.path
			pinnedRef.current = true
			patch(jobId, {
				status: 'queued',
				progress: 0,
				error: undefined,
				path: source,
				rerun: true,
				runLanguage: choices.language,
				runModelPath: choices.modelPath,
				lastRunModelPath: undefined,
				lastRunLanguage: undefined,
				runOptions: choices.options,
				// The live segments are cleared when the run actually starts, so the current
				// transcript stays readable while this one waits behind another job.
			})
			select(jobId)
			void runLoop()
			return true
		},
		[patch, runLoop, select],
	)

	/**
	 * Replace the text of one segment. The write back to the store is fire-and-forget for the same
	 * reason `persist` is: an unwritable file must not cost the user their edit on screen.
	 */
	const updateSegmentText = useCallback(
		(jobId: string, segmentIndex: number, text: string) => {
			const job = jobsRef.current.find((candidate) => candidate.id === jobId)
			const segment = job?.segments[segmentIndex]
			if (!job || !segment || segment.text === text) return
			const segments = job.segments.map((item, index) => (index === segmentIndex ? { ...item, text } : item))
			commit(jobsRef.current.map((candidate) => (candidate.id === jobId ? { ...candidate, segments } : candidate)))
			if (job.savedPath) void updateTranscriptSegments(job.savedPath, segments)
		},
		[commit],
	)

	const setSegmentSpeaker = useCallback(
		(jobId: string, segmentIndex: number, speaker: number) => {
			const job = jobsRef.current.find((candidate) => candidate.id === jobId)
			const segment = job?.segments[segmentIndex]
			// Picking a speaker also settles a boundary line, so an unchanged `speaker` still wins
			// when the line was uncertain.
			if (!job || !segment || (segment.speaker === speaker && !segment.speakers)) return
			const segments = job.segments.map((item, index) => (index === segmentIndex ? { ...item, speaker, speakers: undefined } : item))
			commit(jobsRef.current.map((candidate) => (candidate.id === jobId ? { ...candidate, segments } : candidate)))
			if (job.savedPath) void updateTranscriptSegments(job.savedPath, segments)
		},
		[commit],
	)

	const renameJob = useCallback(
		async (jobId: string, name: string) => {
			const next = name.trim()
			if (!next) return false
			return serializeProjectOperation(jobId, async () => {
				const job = jobsRef.current.find((candidate) => candidate.id === jobId)
				if (!job) return false
				if (!job.savedPath && !job.meeting) {
					patch(jobId, { name: next })
					return true
				}
				if (job.meeting) {
					const renamed = await renameMeeting(job.meeting.folder, next)
					if (!renamed) return false
					const movedTracks = moveTracks(jobsRef.current.find((candidate) => candidate.id === jobId)?.tracks, renamed.folder)
					if (movedTracks) {
						meetingTracksRef.current.delete(job.meeting.folder)
						meetingTracksRef.current.set(renamed.folder, movedTracks)
					}
					const variant = renamed.variants.find((candidate) => candidate.id === job.activeVariantId) ?? renamed.variants[0]
					if (!variant) {
						// A recording whose transcriptions were all deleted still renames its folder.
						patch(jobId, {
							name: renamed.name,
							meeting: { folder: renamed.folder, id: renamed.id, name: renamed.name },
							variants: [],
							activeVariantId: '',
							...(movedTracks ? { tracks: movedTracks } : {}),
						})
						notifyTranscriptsChanged()
						return true
					}
					patch(jobId, {
						name: renamed.name,
						savedPath: await variantRecordPath(renamed.folder, variant),
						path: (await resolveMeetingVariantAudio(renamed.folder, variant)) ?? job.path,
						meeting: { folder: renamed.folder, id: renamed.id, name: renamed.name },
						variants: renamed.variants,
						activeVariantId: variant.id,
						...(movedTracks ? { tracks: movedTracks } : {}),
					})
					notifyTranscriptsChanged()
					return true
				}
				if (!job.savedPath) return false
				const renamed = await renameTranscript(job.savedPath, next)
				if (!renamed) return false
				const latest = jobsRef.current.find((candidate) => candidate.id === jobId)
				patch(jobId, {
					...(latest?.name === job.name || latest?.name === next ? { name: next } : {}),
					savedPath: renamed.path,
					path: renamed.mediaPath ?? job.path,
				})
				notifyTranscriptsChanged()
				return true
			})
		},
		[patch, serializeProjectOperation],
	)

	const previewJobName = useCallback((jobId: string, name: string) => patch(jobId, { name }), [patch])

	/** Same fire-and-forget write-back as the segment edits: the screen must not wait on the disk. */
	const setJobSummary = useCallback(
		(jobId: string, summary: string) => {
			const job = jobsRef.current.find((candidate) => candidate.id === jobId)
			if (!job || job.summary === summary) return
			commit(jobsRef.current.map((candidate) => (candidate.id === jobId ? { ...candidate, summary } : candidate)))
			if (job.savedPath) void updateTranscriptSummary(job.savedPath, summary)
		},
		[commit],
	)

	const setJobThread = useCallback(
		(jobId: string, thread: AiThreadEntry[]) => {
			const job = jobsRef.current.find((candidate) => candidate.id === jobId)
			if (!job) return
			commit(jobsRef.current.map((candidate) => (candidate.id === jobId ? { ...candidate, thread } : candidate)))
			if (job.savedPath) void updateTranscriptThread(job.savedPath, thread)
		},
		[commit],
	)

	const setSpeakerName = useCallback(
		(jobId: string, speaker: number, name: string) => {
			const job = jobsRef.current.find((candidate) => candidate.id === jobId)
			if (!job) return
			const next = name.trim()
			const speakerNames: SpeakerNames = { ...job.speakerNames }
			const speakerNameSources: SpeakerNameSources = { ...job.speakerNameSources }
			if (next) {
				speakerNames[speaker] = next
				speakerNameSources[speaker] = 'user'
			} else {
				delete speakerNames[speaker]
				delete speakerNameSources[speaker]
			}
			if ((job.speakerNames?.[speaker] ?? '') === next) return
			const speakerMemory: SpeakerMemory = { ...job.speakerMemory }
			if (speakerMemory[speaker]) {
				speakerMemory[speaker] = {
					...speakerMemory[speaker],
					state: next ? 'overridden' : 'undetermined',
					profileId: undefined,
					profileName: undefined,
				}
			}
			commit(jobsRef.current.map((candidate) => (candidate.id === jobId ? { ...candidate, speakerNames, speakerNameSources, speakerMemory } : candidate)))
			if (job.savedPath) {
				void updateTranscriptSpeakers(job.savedPath, {
					speakerNames,
					speakerNameSources,
					speakerMemory,
					speakerEmbeddings: job.speakerEmbeddings,
					speakerExcerpts: job.speakerExcerpts,
				})
			}
		},
		[commit],
	)

	/** Write the whole speaker state of a saved job in one atomic record update. */
	const persistSpeakers = useCallback((jobId: string) => {
		const job = jobsRef.current.find((candidate) => candidate.id === jobId)
		if (!job?.savedPath) return
		void updateTranscriptSpeakers(job.savedPath, {
			speakerNames: job.speakerNames,
			speakerNameSources: job.speakerNameSources,
			speakerMemory: job.speakerMemory,
			speakerEmbeddings: job.speakerEmbeddings,
			speakerExcerpts: job.speakerExcerpts,
		})
	}, [])

	const currentPolicy = useCallback(
		(job: Job): NamingPolicyResult => ({
			names: job.speakerNames ?? {},
			nameSources: job.speakerNameSources ?? {},
			memory: job.speakerMemory ?? {},
		}),
		[],
	)

	const commitPolicy = useCallback(
		(jobId: string, result: NamingPolicyResult) => {
			commit(
				jobsRef.current.map((candidate) =>
					candidate.id === jobId
						? {
								...candidate,
								speakerNames: result.names,
								speakerNameSources: result.nameSources,
								speakerMemory: result.memory,
							}
						: candidate,
				),
			)
			persistSpeakers(jobId)
		},
		[commit, persistSpeakers],
	)

	const acceptSpeakerMatch = useCallback(
		(jobId: string, speaker: number) => {
			const job = jobsRef.current.find((candidate) => candidate.id === jobId)
			if (!job) return
			commitPolicy(jobId, acceptSpeaker(currentPolicy(job), speaker))
		},
		[commitPolicy, currentPolicy],
	)

	const rejectSpeakerMatch = useCallback(
		(jobId: string, speaker: number) => {
			const job = jobsRef.current.find((candidate) => candidate.id === jobId)
			if (!job) return
			commitPolicy(jobId, rejectSpeaker(currentPolicy(job), speaker))
		},
		[commitPolicy, currentPolicy],
	)

	const chooseSpeakerProfileFor = useCallback(
		async (jobId: string, speaker: number, profileId: string) => {
			const job = jobsRef.current.find((candidate) => candidate.id === jobId)
			if (!job) return
			const profiles = await loadProfiles()
			const profile = profiles.profiles.find((candidate) => candidate.id === profileId)
			if (!profile) return
			commitPolicy(jobId, chooseSpeakerProfile(currentPolicy(job), speaker, profile))
		},
		[commitPolicy, currentPolicy],
	)

	const rememberVoice = useCallback(
		async (jobId: string, speaker: number) => {
			const job = jobsRef.current.find((candidate) => candidate.id === jobId)
			const stored = job?.speakerEmbeddings?.[speaker]
			const name = job?.speakerNames?.[speaker]?.trim()
			if (!job || !stored || !name) return false
			const vector = decodeEmbeddings({ [speaker]: stored })[speaker]
			if (!vector) return false
			const file = await loadProfiles()
			const remembered = rememberSpeaker(file, {
				name,
				embedding: vector,
				profileId: job.speakerMemory?.[speaker]?.profileId,
			})
			await saveProfiles(remembered.file)
			const entry = job.speakerMemory?.[speaker]
			patch(jobId, {
				speakerMemory: {
					...job.speakerMemory,
					[speaker]: {
						confidence: entry?.confidence ?? 0,
						band: entry?.band ?? 0,
						state: entry?.state === 'undetermined' ? 'overridden' : (entry?.state ?? 'overridden'),
						profileId: remembered.profileId,
						profileName: name,
						excerpt: entry?.excerpt,
						runnerUp: entry?.runnerUp ?? null,
						remembered: true,
					},
				},
			})
			persistSpeakers(jobId)
			return remembered.created
		},
		[patch, persistSpeakers],
	)

	const mergeVoices = useCallback(
		async (jobId: string, from: number, into: number) => {
			const job = jobsRef.current.find((candidate) => candidate.id === jobId)
			if (!job || from === into) return
			const merged = mergeSpeakerVoice(
				{
					segments: job.segments,
					speakerNames: job.speakerNames,
					speakerNameSources: job.speakerNameSources,
					speakerMemory: job.speakerMemory,
					speakerEmbeddings: job.speakerEmbeddings,
					speakerExcerpts: job.speakerExcerpts,
				},
				from,
				into,
			)
			patch(jobId, merged)
			if (job.savedPath) await updateTranscriptSpeakers(job.savedPath, merged)
		},
		[patch],
	)

	/**
	 * Reset a confirmed speaker list: the stored embeddings go through the matching and
	 * calibration path against the current profiles, locally — no re-transcription, no server
	 * round-trip, no audio decoding — and the rows return to their proposal state. A record
	 * without embeddings cannot re-run; the panel says so instead of calling this.
	 */
	const resetSpeakers = useCallback(
		async (jobId: string) => {
			const job = jobsRef.current.find((candidate) => candidate.id === jobId)
			const stored = job?.speakerEmbeddings
			if (!job || !stored || Object.keys(stored).length === 0) return
			const embeddings = decodeEmbeddings(stored)
			if (Object.keys(embeddings).length === 0) return
			const preference = preferenceRef.current
			const profiles = await loadProfiles()
			const policy = resetSpeakerDetermination({
				embeddings,
				excerpts: job.speakerExcerpts,
				profiles: profiles.profiles,
				names: job.speakerNames,
				nameSources: job.speakerNameSources,
				memory: job.speakerMemory,
				thresholds: { autoNameAt: preference.autoNameAt, askAt: preference.askAt },
				modelId: preference.embeddingModelId,
			})
			commitPolicy(jobId, policy)
		},
		[commitPolicy],
	)

	const cancelCurrent = useCallback(() => {
		if (!activeIdRef.current) return
		abortCurrentRef.current = true
		setIsAborting(true)
		emit('abort_transcribe')
	}, [])

	/** Cancel one entry of the activity list: a running job aborts, a waiting one leaves the queue. */
	const cancelJob = useCallback(
		(jobId: string) => {
			const job = jobsRef.current.find((candidate) => candidate.id === jobId)
			if (!job) return
			if (job.status === 'running') {
				if (activeIdRef.current === jobId) cancelCurrent()
				return
			}
			if (job.status === 'queued') patch(jobId, { status: 'cancelled', progress: 0 })
		},
		[cancelCurrent, patch],
	)

	const cancelAll = useCallback(() => {
		abortAllRef.current = true
		abortCurrentRef.current = true
		setIsAborting(true)
		emit('abort_transcribe')
		commit(jobsRef.current.map((job) => (job.status === 'queued' ? { ...job, status: 'cancelled' } : job)))
	}, [commit])

	/**
	 * "New transcription" clears the rows that are done and returns to the empty workspace; the
	 * batch still in flight keeps running and stays visible in the left menu. The empty view is a
	 * deliberate choice, so the queue does not auto-select the next job over it.
	 */
	const clearIdle = useCallback(() => {
		pinnedRef.current = true
		commit(jobsAfterNewSession(jobsRef.current))
		select(null)
	}, [commit, select])

	const selectedJob = jobs.find((job) => job.id === selectedId) ?? null
	const hasResults = jobs.some((job) => job.segments.length > 0)

	return {
		jobs,
		activeId,
		selectedId,
		selectedJob,
		running,
		isAborting,
		hasResults,
		selectJob,
		enqueue,
		transcribeJob,
		hydrate,
		selectVariant,
		deleteVariant,
		rerunMeeting,
		updateSegmentText,
		renameJob,
		previewJobName,
		setJobSummary,
		setJobThread,
		setSpeakerName,
		setSegmentSpeaker,
		acceptSpeakerMatch,
		rejectSpeakerMatch,
		chooseSpeakerProfileFor,
		rememberVoice,
		mergeVoices,
		resetSpeakers,
		cancelCurrent,
		cancelJob,
		cancelAll,
		clearIdle,
		batch,
		batchSummary,
		dismissBatchSummary,
		unexportedCount,
		exportFinished,
	}
}

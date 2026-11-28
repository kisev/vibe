import { invoke } from '@tauri-apps/api/core'
import { emit, listen, type UnlistenFn } from '@tauri-apps/api/event'
import { webviewWindow } from '@tauri-apps/api'
import * as dialog from '@tauri-apps/plugin-dialog'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { m } from '~/paraglide/messages.js'
import * as config from '~/lib/config'
import { pathToNamedPath } from '~/lib/fs'
import { cleanupPartialDownloads, listInstalledModels, type InstalledModel } from '~/lib/model'
import { autoProjectName } from '~/lib/project-name'
import { ensureMeeting, attachMeetingVideo } from '~/lib/meeting-store'
import {
	notifyTranscriptsChanged,
	isSaveTranscriptFailure,
	readTranscript,
	saveTranscript,
	TRANSCRIPT_VERSION,
	type TranscriptRecord,
} from '~/lib/transcripts-store'
import type { NamedPath, ProjectSource } from '~/lib/types'
import { useConfirmExit } from '~/lib/use-confirm-exit'
import { RECORDING_STATE_EVENT, VIDEO_RECORDING_STATE_EVENT, type RecordingStatePayload, type VideoRecordingState } from '~/lib/meeting-browser'
import { hotkeyRecordingActive } from '~/providers/hotkey'
import { useRecordingShortcut } from '~/providers/recording-shortcut'
import { ErrorModalContext } from '~/providers/error-modal'
import { usePreferenceProvider, type Preference } from '~/providers/preference'
import { useAudioDownload } from '~/pages/home/hooks/use-audio-download'
import { useRecording } from '~/pages/home/hooks/use-recording'
import { isComparisonClipPending, OWN_RECORDING_REPORT } from '~/pages/recording-ownership'
import { useDropTarget } from './hooks/use-drop-target'
import { useSummaries, type Summaries } from './hooks/use-summaries'
import { useTranscribeQueue, type TranscribeQueue } from './hooks/use-transcribe-queue'

export type SessionMode = 'idle' | 'working' | 'done'
export type IdlePanel = 'none' | 'record' | 'link' | 'browser'

type Recording = ReturnType<typeof useRecording>
type AudioDownload = ReturnType<typeof useAudioDownload>

export interface Session {
	mode: SessionMode
	queue: TranscribeQueue
	/** AI summaries of finished transcripts (settings → Summarize). */
	summaries: Summaries
	preference: Preference
	dragging: boolean
	panel: IdlePanel
	setPanel: (panel: IdlePanel) => void
	recording: Recording
	/**
	 * True while the main pane shows the running recording instead of the transcription view.
	 * The recorder itself lives above this switch, so navigating never tears it down.
	 */
	recordingView: boolean
	openRecording: () => void
	leaveRecording: () => void
	link: AudioDownload
	collectingFolder: boolean
	browse: () => Promise<void>
	startNew: () => void
}

const SessionContext = createContext<Session | null>(null)

export function useSession() {
	const session = useContext(SessionContext)
	if (!session) throw new Error('useSession must be used inside <SessionProvider>')
	return session
}

const mediaExtensions = [...config.audioExtensions, ...config.videoExtensions]

/** How long a finished recording waits for its video's stop event before letting the save show. */
const PENDING_VIDEO_WAIT = 7_000

export function SessionProvider({ children }: { children: ReactNode }) {
	const navigate = useNavigate()
	const preference = usePreferenceProvider()
	const recordingShortcut = useRecordingShortcut()
	const { setState: setErrorModal } = useContext(ErrorModalContext)
	const queue = useTranscribeQueue()
	const summaries = useSummaries(queue)
	const [panel, setPanel] = useState<IdlePanel>('none')
	const [recordingView, setRecordingView] = useState(false)
	const [collectingFolder, setCollectingFolder] = useState(false)

	const openRecording = useCallback(() => {
		setPanel('record')
		setRecordingView(true)
	}, [])
	const leaveRecording = useCallback(() => setRecordingView(false), [])

	const enqueueRef = useRef(queue.enqueue)
	useEffect(() => {
		enqueueRef.current = queue.enqueue
	}, [queue.enqueue])
	const recordingCompletionRef = useRef({
		hydrate: queue.hydrate,
		transcribeJob: queue.transcribeJob,
		preference,
	})
	useEffect(() => {
		recordingCompletionRef.current = { hydrate: queue.hydrate, transcribeJob: queue.transcribeJob, preference }
	}, [preference, queue.hydrate, queue.transcribeJob])

	const enqueuePaths = useCallback(
		async (paths: string[], source: ProjectSource) => {
			const files: NamedPath[] = []
			for (const item of paths) {
				// A picked or dropped path may be a folder — detect and expand to its media files.
				const isMediaFile = mediaExtensions.some((ext) => item.toLowerCase().endsWith(`.${ext.toLowerCase()}`))
				if (isMediaFile) {
					files.push({ ...(await pathToNamedPath(item)), source })
					continue
				}
				setCollectingFolder(true)
				try {
					const expanded = await invoke<string[]>('glob_files', {
						folder: item,
						patterns: mediaExtensions,
						recursive: preference.advancedTranscribeOptions.includeSubFolders,
					})
					for (const path of expanded) files.push({ ...(await pathToNamedPath(path)), source })
				} catch {
					files.push({ ...(await pathToNamedPath(item)), source })
				} finally {
					setCollectingFolder(false)
				}
			}
			if (files.length) {
				// Starting a transcription is a deliberate move away from the recording status; the
				// recorder keeps running and the banner keeps it reachable.
				setRecordingView(false)
				enqueueRef.current(files)
			}
		},
		[preference.advancedTranscribeOptions.includeSubFolders],
	)
	const dragging = useDropTarget(
		useCallback(
			(paths: string[]) => {
				setPanel('none')
				void enqueuePaths(paths, 'file')
			},
			[enqueuePaths],
		),
	)

	/** Downloaded files remain explicitly URL-sourced after they land on disk. */
	const transcribeDownloads = useCallback(
		async (paths: string[]) => {
			await enqueuePaths(paths, 'url')
		},
		[enqueuePaths],
	)

	const manualRecording = useRecording(openRecording)
	const recording = useMemo(
		() => ({
			...manualRecording,
			isRecording: manualRecording.isRecording || recordingShortcut.isShortcutRecording,
			// The clock lives with the recording, not with the panel showing it: a remounted
			// indicator continues from the real start instead of beginning at 00:00.
			startedAt: manualRecording.isRecording ? manualRecording.startedAt : recordingShortcut.shortcutStartedAt,
		}),
		[manualRecording, recordingShortcut.isShortcutRecording, recordingShortcut.shortcutStartedAt],
	)
	const link = useAudioDownload(transcribeDownloads)

	// The video path, the audio path from `record_finish` and the meeting folder from
	// `saveTranscript` become known at three different moments. Keep whichever arrived first and
	// finish the mux-and-move when the other one lands; no fixed window drops a recording.
	/** A stopped capture waiting for the recording's saved project. */
	const stoppedVideoRef = useRef<{ path: string; session: number; stoppedAt: number } | null>(null)
	/** The saved audio project a stopped capture is waiting to be muxed into. */
	const savedRecordingRef = useRef<{ meetingFolder: string; audioPath: string } | null>(null)
	/** True while this take has a video, so finishing may have to wait briefly for its stop. */
	const videoWithRecordingRef = useRef(false)
	const finalizingVideoRef = useRef(false)
	const audioRecordingRef = useRef(false)
	useEffect(() => {
		const active = recording.isRecording
		if (active && !audioRecordingRef.current) {
			// A new take owns only the videos that run or stop from now on.
			videoWithRecordingRef.current = false
			stoppedVideoRef.current = null
			savedRecordingRef.current = null
		}
		audioRecordingRef.current = active
	}, [recording.isRecording])
	/** Add the meeting sound to the stopped MP4 and move it into the meeting folder. */
	const finalizeVideo = useCallback(async () => {
		const video = stoppedVideoRef.current
		const saved = savedRecordingRef.current
		if (!video || !saved || finalizingVideoRef.current) return
		finalizingVideoRef.current = true
		stoppedVideoRef.current = null
		savedRecordingRef.current = null
		videoWithRecordingRef.current = false
		try {
			let muxWarning: string | null = null
			try {
				// The command verifies the result has an audio stream and fails when it does not,
				// so a silent file is never passed off as the meeting's video.
				await invoke('mux_video_audio', { videoPath: video.path, audioPath: saved.audioPath })
			} catch (reason) {
				console.warn('could not add the meeting audio to the video:', reason)
				muxWarning = m.videoMuxFailed()
			}
			const attached = await attachMeetingVideo(saved.meetingFolder, video.path)
			if (attached) {
				// The meeting index now carries videoPath; refresh the list and the pane that read it.
				notifyTranscriptsChanged()
			} else {
				toast.warning(m.videoAttachFailed(), { description: video.path, position: 'bottom-center' })
			}
			if (muxWarning) toast.warning(muxWarning, { position: 'bottom-center' })
		} finally {
			finalizingVideoRef.current = false
		}
	}, [])
	useEffect(() => {
		const unlisten = listen<VideoRecordingState>(VIDEO_RECORDING_STATE_EVENT, ({ payload }) => {
			if (payload.recording) {
				videoWithRecordingRef.current = true
				return
			}
			if (!payload.path || payload.error) {
				// A failed capture has no file to mux; stop waiting for it.
				videoWithRecordingRef.current = false
				return
			}
			stoppedVideoRef.current = { path: payload.path, session: payload.session, stoppedAt: Date.now() }
			// If the project is already saved, finish now; otherwise `record_finish` does it.
			void finalizeVideo()
		})
		return () => {
			unlisten.then((fn) => fn())
		}
	}, [finalizeVideo])
	/** Wait briefly for the parallel video stop; a late one is still finalized by its event. */
	const waitForVideoStop = useCallback(async (timeoutMs: number) => {
		const deadline = Date.now() + timeoutMs
		while (!stoppedVideoRef.current && videoWithRecordingRef.current && Date.now() < deadline) {
			await new Promise((resolve) => setTimeout(resolve, 100))
		}
	}, [])

	// The meeting chrome starts and stops the same recorder through its own hook. Adopting its
	// reports gives the whole app one recording state, so the main window shows a chrome-started
	// run and a second start is impossible from either side.
	useEffect(() => {
		const unlisten = listen<RecordingStatePayload & { origin?: string }>(RECORDING_STATE_EVENT, ({ payload }) => {
			// emit() delivers to the emitting window too: adopting our own broadcast would take
			// ownership of a run this window started and re-publish it without its device names.
			if (payload.origin === OWN_RECORDING_REPORT) return
			manualRecording.adoptRecording(payload.recording, payload.startedAt)
		})
		return () => {
			unlisten.then((fn) => fn())
		}
	}, [manualRecording.adoptRecording])

	// ...and publishing our own changes reaches a chrome that is already open. The devices are
	// named only for a run this window actually owns: an adopted chrome run carries its own names
	// from the gate, and a run the main window did not resolve devices for must not claim none.
	const ownInputNames = recording.ownsRecording ? manualRecording.inputDevices.map((device) => device.name) : undefined
	const ownOutputNames = recording.ownsRecording ? manualRecording.outputDevices.map((device) => device.name) : undefined
	const ownInputName = ownInputNames ? (ownInputNames[0] ?? null) : undefined
	const ownOutputName = ownOutputNames ? (ownOutputNames[0] ?? null) : undefined
	const shortcutInputNames = recordingShortcut.shortcutDevices?.input ?? null
	const shortcutOutputNames = recordingShortcut.shortcutDevices?.output ?? null
	const shortcutInputName = shortcutInputNames?.[0] ?? null
	const shortcutOutputName = shortcutOutputNames?.[0] ?? null
	useEffect(() => {
		// A run this window did not start carries its own names and channels from the gate.
		let devices: Pick<RecordingStatePayload, 'inputName' | 'outputName' | 'inputNames' | 'outputNames'> = {}
		let sources: RecordingStatePayload['sources']
		if (recording.ownsRecording) {
			devices = { inputName: ownInputName, outputName: ownOutputName, inputNames: ownInputNames, outputNames: ownOutputNames }
			sources = [
				...(manualRecording.inputDevices.length > 0 ? (['microphone'] as const) : []),
				...(manualRecording.outputDevices.length > 0 ? (['system'] as const) : []),
			]
		} else if (recordingShortcut.isShortcutRecording && recordingShortcut.shortcutDevices) {
			devices = {
				inputName: shortcutInputName,
				outputName: shortcutOutputName,
				inputNames: shortcutInputNames ?? [],
				outputNames: shortcutOutputNames ?? [],
			}
			sources = [
				...(shortcutInputNames && shortcutInputNames.length > 0 ? (['microphone'] as const) : []),
				...(shortcutOutputNames && shortcutOutputNames.length > 0 ? (['system'] as const) : []),
			]
		}
		void emit(RECORDING_STATE_EVENT, {
			recording: recording.isRecording,
			startedAt: recording.startedAt,
			...(sources ? { sources } : {}),
			...devices,
			origin: OWN_RECORDING_REPORT,
		})
	}, [
		recording.isRecording,
		recording.startedAt,
		recording.ownsRecording,
		ownInputName,
		ownOutputName,
		ownInputNames,
		ownOutputNames,
		manualRecording.inputDevices,
		manualRecording.outputDevices,
		recordingShortcut.isShortcutRecording,
		recordingShortcut.shortcutDevices,
		shortcutInputName,
		shortcutOutputName,
		shortcutInputNames,
		shortcutOutputNames,
	])

	useEffect(() => {
		recordingShortcut.setNormalRecordingActive(recording.isRecording)
		return () => recordingShortcut.setNormalRecordingActive(false)
	}, [recording.isRecording, recordingShortcut.setNormalRecordingActive])

	useEffect(() => {
		if (recordingShortcut.isShortcutRecording) {
			setPanel('record')
			setRecordingView(true)
		}
	}, [recordingShortcut.isShortcutRecording])

	// A recording owns a view of its own: keep it visible until the person opens a transcript or
	// adds work, and never leave the view latched after the recording ends.
	useEffect(() => {
		if (queue.jobs.length > 0) setRecordingView(false)
	}, [queue.jobs.length])
	// Opening a transcript (including another variant of one already in the queue) is a move away
	// from the recording status; the banner keeps the recorder reachable.
	useEffect(() => {
		setRecordingView(false)
	}, [queue.selectedId])
	useEffect(() => {
		if (!manualRecording.isRecording && !recordingShortcut.isShortcutRecording) setRecordingView(false)
	}, [manualRecording.isRecording, recordingShortcut.isShortcutRecording])

	// A recording becomes a durable project first. Transcription is an optional second step which
	// updates that same project, so a failed/disabled transcription never costs the user the audio.
	useEffect(() => {
		const unlisten: Promise<UnlistenFn> = listen<{
			path: string
			name: string
			warning?: string
			tracks?: { path: string; name: string; truncated?: boolean }[]
		}>('record_finish', async ({ payload }) => {
			// A hotkey run and a comparison-lab clip have their own handlers; saving this clip as a
			// project would move its temp file out from under them.
			if (hotkeyRecordingActive || isComparisonClipPending()) return
			recording.setIsRecording(false)
			setRecordingView(false)
			setPanel('none')
			if (payload.warning) toast.warning(m.recordingRecoveredWarning(), { description: payload.warning, position: 'bottom-center' })

			const { preference: current, hydrate, transcribeJob } = recordingCompletionRef.current
			const name = autoProjectName(payload.name, 'record')
			const createdAt = new Date()
			const saved = await saveTranscript({
				name,
				sourcePath: payload.path,
				projectsPath: current.projectsPath,
				moveSourceMedia: true,
				tracks: payload.tracks,
				segments: [],
				language: current.modelOptions.lang,
				modelPath: current.modelPath,
				createdAt,
			})
			// An empty recording has no speakers, so a refusal cannot happen here; the guard only
			// keeps the save's answer narrowed for the paths below.
			if (!saved || isSaveTranscriptFailure(saved)) {
				const message = `Failed to save recording project; the recording remains at ${payload.path}`
				console.error(message)
				toast.error(m.error(), { description: message, position: 'bottom-center' })
				return
			}

			// The meeting folder exists now. The video may have stopped already or may still be
			// finalizing; give the parallel stop a moment, then hand the pair to the coordinator,
			// which also runs when the video stop event arrives later.
			savedRecordingRef.current = { meetingFolder: saved.meetingFolder, audioPath: saved.mediaPath }
			if (videoWithRecordingRef.current) await waitForVideoStop(PENDING_VIDEO_WAIT)
			await finalizeVideo()

			const record: TranscriptRecord =
				(await readTranscript(saved.recordPath)) ??
				({
					version: TRANSCRIPT_VERSION,
					name,
					sourcePath: saved.mediaPath,
					createdAt: createdAt.toISOString(),
					language: current.modelOptions.lang,
					modelPath: current.modelPath,
					segments: [],
				} satisfies TranscriptRecord)
			// The recording is the meeting's first variant, so the right pane can re-run and compare it.
			const meeting = await ensureMeeting(saved.meetingFolder)
			const jobId = hydrate(
				record,
				saved.recordPath,
				saved.mediaPath,
				'record',
				meeting
					? {
							target: { folder: meeting.folder, id: meeting.id, name: meeting.name },
							variants: meeting.variants,
							activeVariantId: saved.variantId,
						}
					: undefined,
			)
			notifyTranscriptsChanged()
			if (current.autoTranscribeAfterRecording && jobId) transcribeJob(jobId)
		})
		return () => {
			unlisten.then((fn) => fn())
		}
	}, [recording.setIsRecording, waitForVideoStop, finalizeVideo])

	useEffect(() => {
		const unlisten: Promise<UnlistenFn> = listen<string | { message?: string }>('record_error', ({ payload }) => {
			if (hotkeyRecordingActive) return
			const message = typeof payload === 'string' ? payload : payload?.message || m.error()
			// No meeting will be saved, so the silent file must not wait for a later recording.
			stoppedVideoRef.current = null
			savedRecordingRef.current = null
			videoWithRecordingRef.current = false
			recording.setIsRecording(false)
			setRecordingView(false)
			setPanel('none')
			toast.error(m.error(), { description: message, position: 'bottom-center' })
			setErrorModal?.({ log: message, open: true })
		})
		return () => {
			unlisten.then((fn) => fn())
		}
	}, [recording.setIsRecording, setErrorModal])

	// A device that disappears mid-recording ends only its own track in Rust; name it here so the
	// warning is visible while the other devices keep recording.
	useEffect(() => {
		const unlisten: Promise<UnlistenFn> = listen<{ name?: string }>('record_device_lost', ({ payload }) => {
			const name = payload?.name
			if (!name) return
			toast.warning(m.recordingDeviceLost({ name }), { position: 'bottom-center' })
		})
		return () => {
			unlisten.then((fn) => fn())
		}
	}, [])

	// The device opened but delivered no samples: the meeting app is playing somewhere else.
	useEffect(() => {
		const unlisten: Promise<UnlistenFn> = listen<{ name?: string }>('record_device_silent', ({ payload }) => {
			const name = payload?.name
			if (!name) return
			toast.warning(m.recordingDeviceSilent({ name }), { position: 'bottom-center' })
		})
		return () => {
			unlisten.then((fn) => fn())
		}
	}, [])

	const browse = useCallback(async () => {
		/**
		 * One picker for both: macOS' open panel takes files and folders together, so the native
		 * command handles it there. Everywhere else it returns null and the plugin dialog (files
		 * only) stands in — folders still arrive by drag and drop.
		 */
		let picked: string[] | null = null
		try {
			picked = await invoke<string[] | null>('pick_media_paths', { extensions: mediaExtensions })
		} catch (error) {
			console.warn('native picker unavailable:', error)
		}
		if (!picked) {
			const selected = await dialog.open({ multiple: true, filters: [{ name: 'Audio or Video files', extensions: mediaExtensions }] })
			if (!selected) return
			picked = Array.isArray(selected) ? selected : [selected]
		}
		if (!picked.length) return
		setPanel('none')
		await enqueuePaths(picked, 'file')
	}, [enqueuePaths])

	const startNew = useCallback(() => {
		// Only finished rows go: a running or queued batch must survive starting a new transcription.
		queue.clearIdle()
		setPanel('none')
		setRecordingView(false)
	}, [queue])

	// Same guards the old home page ran on mount.
	useEffect(() => {
		async function checkIfCrashedRecently() {
			try {
				if (await invoke<boolean>('is_crashed_recently')) {
					dialog.message(m.crashedRecently())
					await invoke('rename_crash_file')
				}
			} catch (error) {
				console.error(error)
			}
		}

		/** A truncated or corrupt file is not a model, so say so instead of letting server fail on it. */
		function reportCorruptModels(corrupt: InstalledModel[]) {
			for (const model of corrupt) {
				console.error(`corrupt model file ${model.path}: ${model.reason}`)
				toast.error(m.modelFileCorrupt(), {
					description: m.modelFileCorruptDescription({ name: model.name }),
					action: {
						label: m.reDownload(),
						// Re-downloading writes over the broken file rather than beside it.
						onClick: () => navigate('/setup', { state: { replacePath: model.path } }),
					},
				})
			}
		}

		async function checkModelExists() {
			try {
				const modelsFolder = await invoke<string>('get_models_folder')
				// Partial downloads cannot be resumed, so a leftover `.part` is only wasted space.
				await cleanupPartialDownloads(modelsFolder)
				const installed = await listInstalledModels(modelsFolder)
				const models = installed.filter((model) => model.valid)
				reportCorruptModels(installed.filter((model) => !model.valid))
				if (models.length === 0) {
					preference.setModelPath(null)
					if (!preference.skippedSetup) navigate('/setup')
					return
				}
				if (!preference.modelPath || !models.some((model) => model.path === preference.modelPath)) {
					preference.setModelPath(models[0].path)
				}
			} catch (error) {
				console.error(error)
				navigate('/setup')
			}
		}

		async function showWindow() {
			const currentWindow = webviewWindow.getCurrentWebviewWindow()
			await currentWindow.show()
			if (import.meta.env.PROD) await currentWindow.setFocus()
		}

		void checkIfCrashedRecently()
		void checkModelExists()
		void showWindow()
	}, [])

	// Results persist the moment they exist, so closing only warns when something would
	// actually be lost: a run in flight, or finished results that never reached disk
	// (saving disabled or failed).
	const hasUnsavedResults = queue.jobs.some((job) => job.status === 'done' && !job.hydrated && !job.savedPath)
	useConfirmExit(preference.closeToTray, queue.running || hasUnsavedResults)

	// Starting a new transcription deselects the open row without cancelling work, so the empty
	// workspace is what "new" means even while a batch keeps running in the left menu.
	const mode: SessionMode = !queue.selectedJob ? 'idle' : queue.running || queue.jobs.some((job) => job.status === 'queued') ? 'working' : 'done'

	const value = useMemo<Session>(
		() => ({
			mode,
			queue,
			summaries,
			preference,
			dragging,
			panel,
			setPanel,
			recording,
			recordingView,
			openRecording,
			leaveRecording,
			link,
			collectingFolder,
			browse,
			startNew,
		}),
		[
			mode,
			queue,
			summaries,
			preference,
			dragging,
			panel,
			recording,
			recordingView,
			openRecording,
			leaveRecording,
			link,
			collectingFolder,
			browse,
			startNew,
		],
	)

	return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

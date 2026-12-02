// @vitest-environment jsdom

import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelCapabilities } from '~/lib/model'
import type { Preference } from '~/providers/preference'
import {
	buildSharedOptions,
	findExistingJob,
	jobsAfterNewSession,
	playbackTracks,
	reconcileProjectName,
	shouldCelebrate,
	useTranscribeQueue,
	vanishedMeetingFolders,
	type Job,
} from './use-transcribe-queue'
import { TRANSCRIPTS_CHANGED_EVENT, type TranscriptRecord } from '~/lib/transcripts-store'
import type { MeetingTarget, TranscriptVariant } from '~/lib/meeting-store'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => '/models') }))
vi.mock('@tauri-apps/api/path', async () => {
	const path = await import('node:path')
	return {
		documentDir: async () => '/documents',
		join: async (...parts: string[]) => path.posix.join(...parts),
		dirname: async (value: string) => path.posix.dirname(value),
		basename: async (value: string) => path.posix.basename(value),
	}
})
vi.mock('@tauri-apps/api/event', () => ({
	listen: vi.fn(async () => () => {}),
	emit: vi.fn(async () => {}),
}))
vi.mock('@tauri-apps/plugin-fs', () => ({
	exists: fsMocks.exists,
	readTextFile: fsMocks.readTextFile,
}))
vi.mock('~/providers/preference', () => ({ usePreferenceProvider: () => preferenceStub }))
vi.mock('~/providers/error-modal', async () => {
	const { createContext } = await import('react')
	return { ErrorModalContext: createContext(errorState) }
})

const fsMocks = vi.hoisted(() => ({
	exists: vi.fn(async (_path: string) => true),
	readTextFile: vi.fn(async (_path: string) => '{}'),
}))
const preferenceStub = vi.hoisted(() => ({ modelOptions: { lang: 'en' } }))
const errorState = vi.hoisted(() => ({ setState: vi.fn() }))

const modelMocks = vi.hoisted(() => ({ isModelFileUsable: vi.fn(async (_path: string) => true) }))
const toastMocks = vi.hoisted(() => ({ warning: vi.fn() }))
vi.mock('sonner', () => ({ toast: { warning: toastMocks.warning, success: vi.fn(), error: vi.fn(), info: vi.fn() } }))
vi.mock('~/lib/model', async (importOriginal) => {
	const actual = await importOriginal<typeof import('~/lib/model')>()
	return { ...actual, isModelFileUsable: modelMocks.isModelFileUsable }
})

const gigaam: ModelCapabilities = {
	engine: 'gigaam',
	requires_vad: true,
	languages: ['ru'],
	language_detection: false,
	streaming: false,
	translation: false,
	timestamps: true,
	text_prompts: false,
	stable_timestamps: false,
	decoding_options: false,
	max_input_seconds: 25,
}

const whisper: ModelCapabilities = {
	engine: 'whisper',
	requires_vad: false,
	languages: ['en'],
	language_detection: true,
	streaming: true,
	translation: true,
	timestamps: true,
	text_prompts: true,
	stable_timestamps: true,
	decoding_options: true,
}

function preferenceWith(
	capabilities: ModelCapabilities,
	overrides: {
		diarizeEnabled?: boolean
		stableTimestampsEnabled?: boolean
		chunkSeconds?: number | null
		ffmpegOptions?: { normalize_loudness: boolean; custom_command: string | null }
		voiceMemoryEnabled?: boolean
		embeddingModelId?: string
		diarizationModelId?: string
		vadModelId?: string
	} = {},
) {
	return {
		modelMetadata: { format: 'gguf', capabilities },
		diarizeEnabled: false,
		diarizationModelId: 'nemotron-3-diarization',
		// Silero, the VAD every test used to get by name; the default selection
		// is Nemotron-3 and has its own test below.
		vadModelId: 'vibe-silero-vad-6.2.0',
		stableTimestampsEnabled: false,
		chunkSeconds: null,
		ffmpegOptions: { normalize_loudness: false, custom_command: null },
		voiceMemoryEnabled: false,
		embeddingModelId: 'nvidia-titanet-large',
		...overrides,
	} as unknown as Preference
}

beforeEach(() => toastMocks.warning.mockClear())

describe('shared transcription options', () => {
	it('passes the required VAD model to GigaAM', async () => {
		expect(await buildSharedOptions(preferenceWith(gigaam))).toEqual({ vad_model: '/models/ggml-silero-v6.2.0.bin' })
	})

	it('sends the default Nemotron-3 VAD, the diarization model\'s own file', async () => {
		expect(await buildSharedOptions(preferenceWith(gigaam, { vadModelId: 'nemotron-3-vad' }))).toEqual({ vad_model: '/models/nemotron-3-diarization-Q8_0.gguf' })
	})

	it('drops the VAD when the selected entry is not on disk', async () => {
		modelMocks.isModelFileUsable.mockImplementation(async (path: string) => !path.includes('silero'))
		try {
			expect(await buildSharedOptions(preferenceWith(gigaam))).toEqual({})
		} finally {
			modelMocks.isModelFileUsable.mockImplementation(async (_path: string) => true)
		}
	})

	it('carries the audio-processing settings when they do something', async () => {
		const options = await buildSharedOptions(preferenceWith(gigaam, { ffmpegOptions: { normalize_loudness: true, custom_command: null } }))
		expect(options.ffmpeg_options).toEqual({ normalize_loudness: true, custom_command: null })
	})

	it('sends no processing when both settings are off', async () => {
		const options = await buildSharedOptions(preferenceWith(gigaam))
		expect(options).not.toHaveProperty('ffmpeg_options')
	})

	it('keeps diarization working for GigaAM', async () => {
		expect(await buildSharedOptions(preferenceWith(gigaam, { diarizeEnabled: true }))).toEqual({
			diarize_model: '/models/nemotron-3-diarization-Q8_0.gguf',
			vad_model: '/models/ggml-silero-v6.2.0.bin',
		})
	})

	it('sends the diarization model selected in the catalog', async () => {
		const options = await buildSharedOptions(preferenceWith(gigaam, { diarizeEnabled: true, diarizationModelId: 'diar_streaming_sortformer_4spk-v2.1' }))
		expect(options.diarize_model).toBe('/models/diar_streaming_sortformer_4spk-v2.1-Q8_0.gguf')
	})

	it('drops a missing diarization file with a warning instead of failing the transcription', async () => {
		modelMocks.isModelFileUsable.mockImplementation(async (path: string) => !path.includes('nemotron'))
		const options = await buildSharedOptions(preferenceWith(gigaam, { diarizeEnabled: true }))
		expect(options).not.toHaveProperty('diarize_model')
		expect(toastMocks.warning).toHaveBeenCalled()
		modelMocks.isModelFileUsable.mockImplementation(async (_path: string) => true)
	})

	it('sends the embedding model when voice memory is on and the file is usable', async () => {
		const options = await buildSharedOptions(preferenceWith(gigaam, { diarizeEnabled: true, voiceMemoryEnabled: true }))
		expect(options.embedding_model).toBe('/models/titanet-large-F16.gguf')
		expect(options.diarize_model).toBe('/models/nemotron-3-diarization-Q8_0.gguf')
	})

	it('sends no embedding model when diarization is disabled', async () => {
		const options = await buildSharedOptions(preferenceWith(gigaam, { voiceMemoryEnabled: true }))
		expect(options).not.toHaveProperty('embedding_model')
	})

	it('skips voice memory silently when the embedding model is not installed', async () => {
		modelMocks.isModelFileUsable.mockImplementation(async (path: string) => !path.includes('titanet'))
		const options = await buildSharedOptions(preferenceWith(gigaam, { diarizeEnabled: true, voiceMemoryEnabled: true }))
		expect(options).not.toHaveProperty('embedding_model')
		expect(options.diarize_model).toBe('/models/nemotron-3-diarization-Q8_0.gguf')
		modelMocks.isModelFileUsable.mockImplementation(async (_path: string) => true)
	})

	it('never sends stable timestamps to GigaAM, even if the setting is left on', async () => {
		const options = await buildSharedOptions(preferenceWith(gigaam, { stableTimestampsEnabled: true }))
		expect(options).not.toHaveProperty('stable_timestamps')
		expect(options).toEqual({ vad_model: '/models/ggml-silero-v6.2.0.bin' })
	})

	it('still sends stable timestamps to Whisper', async () => {
		expect(await buildSharedOptions(preferenceWith(whisper, { stableTimestampsEnabled: true }))).toEqual({
			vad_model: '/models/ggml-silero-v6.2.0.bin',
			stable_timestamps: true,
		})
	})

	it('sends a custom chunk length to a bounded engine', async () => {
		expect(await buildSharedOptions(preferenceWith(gigaam, { chunkSeconds: 10 }))).toEqual({
			vad_model: '/models/ggml-silero-v6.2.0.bin',
			chunk_seconds: 10,
		})
	})

	it('clamps a custom chunk length to the engine maximum', async () => {
		expect(await buildSharedOptions(preferenceWith(gigaam, { chunkSeconds: 999 }))).toEqual({
			vad_model: '/models/ggml-silero-v6.2.0.bin',
			chunk_seconds: 25,
		})
	})

	it('never sends a chunk length to Whisper or when it is unset', async () => {
		expect(await buildSharedOptions(preferenceWith(whisper, { chunkSeconds: 10 }))).not.toHaveProperty('chunk_seconds')
		expect(await buildSharedOptions(preferenceWith(gigaam))).not.toHaveProperty('chunk_seconds')
	})
})

describe('project name reconciliation', () => {
	it('keeps reconciling when the live title changes during a slow rename', async () => {
		let liveName = 'Second draft'
		const rename = vi.fn(async (_path: string, name: string) => {
			if (name === 'Second draft') liveName = 'Final title'
			return {
				path: `/projects/${name}/transcript.vibe.json`,
				mediaPath: `/projects/${name}/audio.wav`,
				name,
				createdAt: new Date(0),
			}
		})

		const result = await reconcileProjectName(
			'Original',
			{ recordPath: '/projects/Original/transcript.vibe.json', mediaPath: '/projects/Original/audio.wav' },
			() => liveName,
			rename,
		)

		expect(rename.mock.calls.map(([, name]) => name)).toEqual(['Second draft', 'Final title'])
		expect(result).toEqual({
			recordPath: '/projects/Final title/transcript.vibe.json',
			mediaPath: '/projects/Final title/audio.wav',
		})
	})
})

function job(overrides: Partial<Job> = {}): Job {
	return {
		id: 'job-1',
		name: 'Standup',
		path: '/projects/Standup/audio.wav',
		status: 'running',
		progress: 42,
		segments: [],
		meeting: { folder: '/projects/Standup', id: 'meeting-1', name: 'Standup' },
		...overrides,
	}
}

describe('meeting activity', () => {
	it('reuses the running job when its meeting is opened again instead of adding an idle copy', () => {
		const running = job()
		expect(findExistingJob([running], running.meeting, `/projects/Standup/transcripts/v1.vibe.json`)).toBe(running)
	})

	it('matches a record without a meeting by its saved path', () => {
		const saved = job({ meeting: undefined, savedPath: '/projects/One/transcript.vibe.json' })
		expect(findExistingJob([saved], undefined, '/projects/One/transcript.vibe.json')).toBe(saved)
		expect(findExistingJob([saved], undefined, '/projects/Two/transcript.vibe.json')).toBeUndefined()
	})

	it("resolves a record's device tracks against its project folder for playback", () => {
		expect(playbackTracks({ tracks: [{ file: 'tracks/01-USB Mic.wav', name: 'USB Mic' }] }, '/projects/Standup')).toEqual([
			{ file: 'tracks/01-USB Mic.wav', name: 'USB Mic', path: '/projects/Standup/tracks/01-USB Mic.wav' },
		])
		expect(playbackTracks({ tracks: [] }, '/projects/Standup')).toBeUndefined()
		expect(playbackTracks({ tracks: [{ file: 'tracks/01-USB Mic.wav', name: 'USB Mic' }] }, null)).toBeUndefined()
	})
})

describe('starting a new transcription', () => {
	it('keeps running and queued jobs and drops idle and hydrated-done rows', () => {
		const running = job({ id: 'running', status: 'running' })
		const queued = job({ id: 'queued', status: 'queued' })
		const done = job({ id: 'done', status: 'done' })
		const hydrated = job({ id: 'hydrated', status: 'done', hydrated: true, savedPath: '/projects/Old/transcript.vibe.json' })
		const failed = job({ id: 'failed', status: 'error' })
		const cancelled = job({ id: 'cancelled', status: 'cancelled' })

		expect(jobsAfterNewSession([done, running, hydrated, queued, failed, cancelled])).toEqual([running, queued])
	})
})

describe('completion celebration', () => {
	it('never celebrates an aborted run, even after a file finished', () => {
		expect(shouldCelebrate({ completedAny: true, aborted: true })).toBe(false)
	})

	it('celebrates only a natural end that produced a result', () => {
		expect(shouldCelebrate({ completedAny: true, aborted: false })).toBe(true)
		expect(shouldCelebrate({ completedAny: false, aborted: false })).toBe(false)
		expect(shouldCelebrate({ completedAny: false, aborted: true })).toBe(false)
	})
})

describe('a deleted meeting closes its open view', () => {
	it('names the folders that no longer exist', async () => {
		const exists = vi.fn(async (path: string) => path !== '/projects/gone')
		expect(await vanishedMeetingFolders(new Set(['/projects/gone', '/projects/here']), exists)).toEqual(['/projects/gone'])
	})

	it('treats a check that itself fails as a meeting still present', async () => {
		const exists = vi.fn(async () => {
			throw new Error('offline')
		})
		expect(await vanishedMeetingFolders(new Set(['/projects/here']), exists)).toEqual([])
	})

	const meeting: MeetingTarget = { folder: '/projects/Standup', id: 'meeting-1', name: 'Standup' }
	const variants: TranscriptVariant[] = [{ id: 'v1', createdAt: '2026-08-26T10:20:30.000Z', modelPath: null, file: 'v1.vibe.json' }]
	const record: TranscriptRecord = {
		version: 1,
		name: 'Standup',
		sourcePath: '/projects/Standup/audio.wav',
		createdAt: '2026-08-26T10:20:30.000Z',
		segments: [],
	}

	async function openStandup() {
		const view = renderHook(() => useTranscribeQueue())
		await act(async () => {
			view.result.current.hydrate(record, '/projects/Standup/transcripts/v1.vibe.json', '/projects/Standup/audio.wav', undefined, {
				target: meeting,
				variants,
				activeVariantId: 'v1',
			})
		})
		expect(view.result.current.selectedJob?.meeting?.folder).toBe('/projects/Standup')
		return view
	}

	it('drops the open job and returns the session to the empty state when the folder is gone', async () => {
		const view = await openStandup()
		fsMocks.exists.mockImplementation(async (path: string) => path !== '/projects/Standup')

		await act(async () => {
			window.dispatchEvent(new CustomEvent(TRANSCRIPTS_CHANGED_EVENT))
		})
		await waitFor(() => expect(view.result.current.jobs).toHaveLength(0))

		// The empty workspace is the point: nothing is auto-selected over it.
		expect(view.result.current.selectedId).toBeNull()
		expect(view.result.current.selectedJob).toBeNull()
		view.unmount()
	})

	it('keeps the open job when the meeting folder still exists', async () => {
		const view = await openStandup()
		fsMocks.exists.mockResolvedValue(true)

		await act(async () => {
			window.dispatchEvent(new CustomEvent(TRANSCRIPTS_CHANGED_EVENT))
		})
		await act(async () => {
			await Promise.resolve()
		})

		expect(view.result.current.jobs).toHaveLength(1)
		expect(view.result.current.selectedJob?.name).toBe('Standup')
		view.unmount()
	})
})

describe('switching the active variant', () => {
	const meeting: MeetingTarget = { folder: '/projects/Standup', id: 'meeting-1', name: 'Standup' }
	const variants: TranscriptVariant[] = [
		{ id: 'v1', createdAt: '2026-08-26T10:20:30.000Z', modelPath: null, file: 'v1.vibe.json' },
		{ id: 'v2', createdAt: '2026-08-27T09:00:00.000Z', modelPath: null, file: 'v2.vibe.json' },
	]
	const recordFor = (text: string, speaker: number): TranscriptRecord => ({
		version: 1,
		name: 'Standup',
		sourcePath: '/projects/Standup/audio.wav',
		createdAt: '2026-08-26T10:20:30.000Z',
		segments: [{ start: 0, stop: 100, text, speaker }],
		speakerNames: { [speaker]: speaker === 1 ? 'Анна' : 'Igor' },
	})

	async function openStandup() {
		const view = renderHook(() => useTranscribeQueue())
		await act(async () => {
			view.result.current.hydrate(recordFor('Hello', 1), '/projects/Standup/transcripts/v1.vibe.json', '/projects/Standup/audio.wav', undefined, {
				target: meeting,
				variants,
				activeVariantId: 'v1',
			})
		})
		expect(view.result.current.selectedJob?.activeVariantId).toBe('v1')
		return view
	}

	it('swaps the session to the chosen variant: segments, saved path, active id and speaker state', async () => {
		const view = await openStandup()
		fsMocks.readTextFile.mockImplementation(async (path: string) =>
			path.endsWith('v2.vibe.json') ? JSON.stringify(recordFor('Bonjour', 2)) : JSON.stringify(recordFor('Hello', 1)),
		)

		const jobId = view.result.current.selectedJob!.id
		let switched: boolean | undefined
		await act(async () => {
			switched = await view.result.current.selectVariant(jobId, 'v2')
		})

		expect(switched).toBe(true)
		const job = view.result.current.selectedJob!
		expect(job.activeVariantId).toBe('v2')
		expect(job.segments).toEqual([{ start: 0, stop: 100, text: 'Bonjour', speaker: 2 }])
		expect(job.savedPath).toBe('/projects/Standup/transcripts/v2.vibe.json')
		expect(job.speakerNames).toEqual({ 2: 'Igor' })
		view.unmount()
	})

	it('refuses the switch and keeps the current variant when the record file is unreadable', async () => {
		const view = await openStandup()
		fsMocks.readTextFile.mockImplementation(async (path: string) => (path.endsWith('v2.vibe.json') ? '' : JSON.stringify(recordFor('Hello', 1))))

		const jobId = view.result.current.selectedJob!.id
		let switched: boolean | undefined
		await act(async () => {
			switched = await view.result.current.selectVariant(jobId, 'v2')
		})

		expect(switched).toBe(false)
		expect(view.result.current.selectedJob?.activeVariantId).toBe('v1')
		view.unmount()
	})
})

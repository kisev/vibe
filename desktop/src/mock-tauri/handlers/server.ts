// Mock handlers for the transcription / model commands (Server backend).
// Simulates model loading, streaming transcription and downloads with real timers
// so the UI exercises the same progress/abort code paths as the desktop runtime.
import { emitMockEvent, onMockEvent } from '../event-bus'
import { DEFAULT_MODEL_FILE, DOWNLOAD_TICKS, DOWNLOAD_TICK_MS, MODELS_FOLDER, TRANSCRIBE_SEGMENT_INTERVAL_MS, sampleSegments, virtualFs } from '../state'
import type { CommandHandlerMap } from '../types'

interface Segment {
	start: number
	stop: number
	text: string
	speaker?: number
}

interface ServerError {
	code: string
	message: string
}

function serverError(code: string, message: string): ServerError {
	return { code, message }
}

function sleep(ms: number) {
	return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

const MOCK_LANGUAGES = [
	'en',
	'zh',
	'de',
	'es',
	'ru',
	'ko',
	'fr',
	'ja',
	'pt',
	'tr',
	'pl',
	'ca',
	'nl',
	'ar',
	'sv',
	'it',
	'id',
	'hi',
	'fi',
	'vi',
	'he',
	'uk',
	'el',
	'ms',
	'cs',
	'ro',
	'da',
	'hu',
	'ta',
	'no',
	'th',
	'ur',
	'hr',
	'bg',
	'lt',
	'la',
	'mi',
	'ml',
	'cy',
	'sk',
	'te',
	'fa',
	'lv',
	'bn',
	'sr',
	'az',
	'sl',
	'kn',
	'et',
	'mk',
]

// Module level state, reset only by the mock itself.
let apiBaseUrl: string | null = null
// The user's persisted intent, kept separate from whether the mock process is alive.
let apiEnabled = false

function fileExists(path: unknown): boolean {
	return typeof path === 'string' && virtualFs.has(path)
}

/** Emits `download_progress` payloads (url-attributed, like the Rust side); resolves false when aborted. */
async function runDownloadTicks(abortEvent: string, url: string): Promise<boolean> {
	const total = 100_000_000
	let aborted = false
	const unsub = onMockEvent(abortEvent, () => {
		aborted = true
	})
	try {
		for (let tick = 1; tick <= DOWNLOAD_TICKS; tick += 1) {
			await sleep(DOWNLOAD_TICK_MS)
			if (aborted) return false
			const current = Math.round((total * tick) / DOWNLOAD_TICKS)
			emitMockEvent('download_progress', { url, current, total })
		}
		return !aborted
	} finally {
		unsub()
	}
}

function runTranscribe(
	options: Record<string, unknown>,
): Promise<{ processing_time: { secs: number; nanos: number }; segments: Segment[]; word_segments: undefined }> {
	return new Promise((resolve, reject) => {
		if (!fileExists(options.path)) {
			reject(serverError('invalid_request', `File not found: ${String(options.path ?? '')}`))
			return
		}

		const diarize = typeof options.diarize_model === 'string' && options.diarize_model.length > 0
		const segments: Segment[] = sampleSegments.map((segment, index) =>
			diarize ? { ...segment, speaker: index % 2 } : { start: segment.start, stop: segment.stop, text: segment.text },
		)

		const startedAt = Date.now()
		let timer: ReturnType<typeof setInterval> | null = null
		let unsub: (() => void) | null = null
		let index = 0
		let settled = false

		function cleanup() {
			if (timer !== null) {
				clearInterval(timer)
				timer = null
			}
			if (unsub) {
				unsub()
				unsub = null
			}
		}

		function onAbort() {
			if (settled) return
			settled = true
			cleanup()
			reject(serverError('aborted', 'transcription aborted'))
		}

		function tick() {
			if (settled) return
			const segment = segments[index]
			index += 1
			emitMockEvent('transcribe_progress', Math.round((index / segments.length) * 100))
			if (segment) {
				emitMockEvent('new_segment', segment)
			}
			if (index >= segments.length) {
				settled = true
				cleanup()
				resolve({
					processing_time: { secs: Math.max(1, Math.round((Date.now() - startedAt) / 1000)), nanos: 0 },
					segments,
					word_segments: undefined,
				})
			}
		}

		unsub = onMockEvent('abort_transcribe', onAbort)
		emitMockEvent('transcribe_progress', 0)
		timer = setInterval(tick, TRANSCRIBE_SEGMENT_INTERVAL_MS)
	})
}

/** The path the mock server last loaded, so a repeat reports it as resident. */
let mockLoadedModel: string | null = null

export const serverHandlers: CommandHandlerMap = {
	get_models_folder: () => MODELS_FOLDER,

	// ({ modelPath }) - every mock model reports the same whisper capabilities.
	get_model_metadata: () => ({
		format: 'gguf',
		capabilities: {
			engine: 'whisper',
			requires_vad: false,
			languages: MOCK_LANGUAGES,
			language_detection: true,
			streaming: true,
			translation: true,
			timestamps: true,
			text_prompts: true,
			stable_timestamps: true,
			decoding_options: true,
			max_input_seconds: null,
		},
	}),

	load_model: async () => {
		await sleep(300)
		return 'ok'
	},

	// The comparison asks the server whether the model was warm. Repeating the
	// same path reports it as resident, which is what the real server does.
	load_model_with_residency: async (args) => {
		await sleep(300)
		const path = String(args.modelPath ?? '')
		const residency = mockLoadedModel === path ? 'resident' : 'loaded'
		mockLoadedModel = path
		return { residency, gpu_fallback: false }
	},

	transcribe: (args) => {
		const options = (args.options ?? {}) as Record<string, unknown>
		return runTranscribe(options)
	},

	// The browser mode has no real integrity checks: every listed file is usable.
	check_model_files: (args) =>
		((args.paths ?? []) as string[]).map((path) => ({ path, valid: true, size: 0, reason: null })),

	cleanup_partial_downloads: () => [],

	download_model: async (args) => {
		const path = String(args.path ?? `${MODELS_FOLDER}/${DEFAULT_MODEL_FILE}`)
		const completed = await runDownloadTicks('abort_download', String(args.url ?? ''))
		if (!completed) {
			return { status: 'cancelled' }
		}
		virtualFs.set(path, null)
		return { status: 'completed', path }
	},

	download_file: async (args) => {
		const path = String(args.path ?? '')
		const completed = await runDownloadTicks('abort_download', String(args.url ?? ''))
		if (completed && path) {
			virtualFs.set(path, null)
		}
		return undefined
	},

	get_gpu_devices: () => [{ index: 0, name: 'Mock GPU (Apple M-series)', description: 'mock', type: 'integrated' }],

	get_api_base_url: () => apiBaseUrl,

	api_server_enabled: () => apiEnabled,

	start_api_server: () => {
		apiEnabled = true
		apiBaseUrl = 'http://127.0.0.1:33333'
		return apiBaseUrl
	},

	stop_api_server: () => {
		apiEnabled = false
		apiBaseUrl = null
		return true
	},

	// Releasing the binary for an update must not clear the user's intent.
	stop_api_server_process: () => {
		apiBaseUrl = null
		return true
	},

	is_avx2_enabled: () => true,

	get_commit_hash: () => 'mockhash',

	get_cargo_features: () => ['vulkan'],

	get_logs: () =>
		[
			{ fields: { message: 'mock log line' } },
			{ fields: { message: 'mock log line: model loaded' } },
			{ fields: { message: 'mock log line: ERROR simulated failure' } },
		]
			.map((line) => JSON.stringify(line))
			.join('\n'),
}

// The pure half of the comparison lab: `runComparison` against a fake world. The
// Tauri-backed `tauriComparisonIo` is deliberately out of scope — everything that
// touches the OS lives there, while the runner only needs the injected contract.
import { invoke } from '@tauri-apps/api/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderExport } from '~/lib/auto-export'
import * as config from '~/lib/config'
import {
	comparisonFolderName,
	comparisonStamp,
	runComparison,
	tauriComparisonIo,
	type ComparisonIo,
	type ComparisonModel,
	type ComparisonStatus,
	type ModelResidency,
} from './model-comparison'

// The module imports Tauri globals and the markdown renderer at load time; none of
// them is on the path under test, so keep the real modules out of the runner.
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/path', () => ({ join: vi.fn() }))
vi.mock('@tauri-apps/plugin-fs', () => ({ mkdir: vi.fn(), writeTextFile: vi.fn() }))
vi.mock('~/lib/transcripts-store', () => ({ transcriptsFolder: vi.fn() }))
vi.mock('~/lib/auto-export', () => ({ renderExport: vi.fn() }))
// A comparison run names the VAD only when its file is usable, like the queue does.
vi.mock('~/lib/model', async (importOriginal) => ({
	...(await importOriginal<typeof import('~/lib/model')>()),
	isModelFileUsable: vi.fn(async () => true),
}))

const input = { path: '/rec/clip.wav', name: 'clip.wav' }
const models: ComparisonModel[] = [
	{ name: 'Alpha', path: '/models/alpha.gguf' },
	{ name: 'Beta', path: '/models/beta.gguf' },
	{ name: 'Gamma', path: '/models/gamma.gguf' },
]
const stamp = '2024-05-06_07-08-09'
const folder = `/projects/comparisons/${stamp}-clip`

/** A fake world with an explicit call log, a write record, and per-model failures. */
function fakeIo(failures: { load?: string; transcribe?: string; render?: string } = {}, residencies: Partial<Record<string, ModelResidency | null>> = {}) {
	const calls: string[] = []
	const writes: { path: string; text: string }[] = []
	const io: ComparisonIo = {
		loadModel: async (path) => {
			calls.push(`load ${path}`)
			if (path === failures.load) throw new Error(`cannot load ${path}`)
			return residencies[path] ?? null
		},
		transcribe: async (modelPath, path, language) => {
			calls.push(`transcribe ${path} ${language}`)
			// Tauri rejects with a bare string, so one test keeps that rejection shape.
			if (modelPath === failures.transcribe) return Promise.reject('no audio track')
			return [{ start: 0, stop: 1, text: 'spoken words' }]
		},
		renderMarkdown: async (name, segments) => {
			calls.push(`render ${name}`)
			if (name === failures.render) throw new Error('render exploded')
			return `# ${name}\n${segments.map((segment) => segment.text).join('\n')}`
		},
		comparisonsFolder: async () => '/projects/comparisons',
		join: async (...parts) => parts.join('/'),
		mkdir: async (path) => {
			calls.push(`mkdir ${path}`)
		},
		writeText: async (path, text) => {
			calls.push(`write ${path}`)
			writes.push({ path, text })
		},
	}
	return { io, calls, writes }
}

describe('runComparison', () => {
	beforeEach(() => {
		// Freeze only Date: the folder stamp is local time, while the real performance
		// clock keeps running (nothing here waits on timers).
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(new Date(2024, 4, 6, 7, 8, 9))
	})
	afterEach(() => vi.useRealTimers())

	it('writes the rendered transcript of every model into one shared folder', async () => {
		const { io, writes } = fakeIo()
		const runs = await runComparison(input, models.slice(0, 2), 'en', io)

		expect(runs.map((run) => run.status)).toEqual(['done', 'done'])
		expect(writes).toEqual([
			{ path: `${folder}/Alpha.md`, text: '# Alpha\nspoken words' },
			{ path: `${folder}/Beta.md`, text: '# Beta\nspoken words' },
		])
		expect(runs.map((run) => run.outputPath)).toEqual([`${folder}/Alpha.md`, `${folder}/Beta.md`])
		expect(runs.every((run) => typeof run.seconds === 'number' && Number.isFinite(run.seconds) && run.seconds >= 0)).toBe(true)
		expect(runs.map((run) => run.error)).toEqual([undefined, undefined])
	})

	it('records the server’s residency answer and leaves an absent one unknown', async () => {
		const { io } = fakeIo({}, { '/models/alpha.gguf': 'resident', '/models/beta.gguf': 'loaded' })

		const runs = await runComparison(input, models, 'en', io)

		// Gamma has no answer: a server without the field must not be read as either.
		expect(runs.map((run) => run.residency)).toEqual(['resident', 'loaded', 'unknown'])
	})

	it('does not assume a residency when the load fails', async () => {
		const { io } = fakeIo({ load: '/models/beta.gguf' }, { '/models/alpha.gguf': 'loaded' })

		const runs = await runComparison(input, models.slice(0, 2), 'en', io)

		expect(runs.map((run) => run.status)).toEqual(['done', 'error'])
		expect(runs[1].residency).toBeUndefined()
	})

	it('runs one model at a time: no load starts before the previous run finished', async () => {
		const { io, calls } = fakeIo()
		await runComparison(input, models, 'en', io)

		expect(calls.filter((call) => /^(load|transcribe|render|write)/.test(call))).toEqual([
			'load /models/alpha.gguf',
			'transcribe /rec/clip.wav en',
			'render Alpha',
			`write ${folder}/Alpha.md`,
			'load /models/beta.gguf',
			'transcribe /rec/clip.wav en',
			'render Beta',
			`write ${folder}/Beta.md`,
			'load /models/gamma.gguf',
			'transcribe /rec/clip.wav en',
			'render Gamma',
			`write ${folder}/Gamma.md`,
		])
	})

	it('keeps two models with the same display name in separate files', async () => {
		const { io, writes } = fakeIo()
		const twins: ComparisonModel[] = [
			{ name: 'Alpha', path: '/models/one.gguf' },
			{ name: 'Alpha', path: '/models/two.gguf' },
		]

		const runs = await runComparison(input, twins, 'en', io)

		expect(writes.map((write) => write.path)).toEqual([`${folder}/Alpha.md`, `${folder}/Alpha (2).md`])
		expect(runs.map((run) => run.outputPath)).toEqual([`${folder}/Alpha.md`, `${folder}/Alpha (2).md`])
	})

	it('creates the comparison folder once, before the first run', async () => {
		const { io, calls } = fakeIo()
		await runComparison(input, models, 'en', io)

		expect(calls.filter((call) => call.startsWith('mkdir'))).toEqual([`mkdir ${folder}`])
	})

	it('isolates a load failure: the failed model errors, the rest still run', async () => {
		const { io, writes } = fakeIo({ load: '/models/beta.gguf' })
		const runs = await runComparison(input, models, 'en', io)

		expect(runs.map((run) => run.status)).toEqual(['done', 'error', 'done'])
		expect(runs[1].error).toBe('cannot load /models/beta.gguf')
		expect(runs[1].outputPath).toBeUndefined()
		expect(runs[1].seconds).toBeUndefined()
		expect(writes.map((write) => write.path)).toEqual([`${folder}/Alpha.md`, `${folder}/Gamma.md`])
	})

	it('isolates a transcribe failure and keeps a string rejection verbatim', async () => {
		const { io, writes } = fakeIo({ transcribe: '/models/beta.gguf' })
		const runs = await runComparison(input, models, 'en', io)

		expect(runs.map((run) => run.status)).toEqual(['done', 'error', 'done'])
		expect(runs[1].error).toBe('no audio track')
		expect(writes.map((write) => write.path)).toEqual([`${folder}/Alpha.md`, `${folder}/Gamma.md`])
	})

	it('reports every transition in run order and hands out snapshots', async () => {
		const events: { name: string; status: ComparisonStatus; index: number }[] = []
		const { io, writes } = fakeIo()
		const runs = await runComparison(input, models.slice(0, 2), 'en', io, (run, index) => {
			events.push({ name: run.model.name, status: run.status, index })
			// A listener scribbling on its copy must not steer the runner: neither the
			// run's fields nor the model it is about to render and name a file after.
			run.status = 'error'
			run.seconds = -1
			run.model.name = 'Corrupted'
		})

		expect(events).toEqual([
			{ name: 'Alpha', status: 'running', index: 0 },
			{ name: 'Alpha', status: 'done', index: 0 },
			{ name: 'Beta', status: 'running', index: 1 },
			{ name: 'Beta', status: 'done', index: 1 },
		])
		expect(runs.map((run) => run.status)).toEqual(['done', 'done'])
		expect(writes.map((write) => write.path)).toEqual([`${folder}/Alpha.md`, `${folder}/Beta.md`])
	})

	it('turns a render failure into that run’s error instead of aborting', async () => {
		const { io, writes } = fakeIo({ render: 'Beta' })
		const runs = await runComparison(input, models.slice(0, 2), 'en', io)

		expect(runs.map((run) => run.status)).toEqual(['done', 'error'])
		expect(runs[1].error).toBe('render exploded')
		expect(writes.map((write) => write.path)).toEqual([`${folder}/Alpha.md`])
	})
})

describe('tauriComparisonIo transcribe options', () => {
	const io = () => tauriComparisonIo({ gpuDevice: null, noGpu: false, unloadTimeoutMinutes: 5 }, null)
	const invokeMock = invoke as unknown as ReturnType<typeof vi.fn>

	beforeEach(() => invokeMock.mockReset())

	it('reads the load residency from the richer load command and keeps an absent field unknown', async () => {
		invokeMock.mockResolvedValueOnce({ residency: 'resident', gpu_fallback: false })
		await expect(io().loadModel('/models/alpha.gguf')).resolves.toBe('resident')
		expect(invokeMock).toHaveBeenLastCalledWith('load_model_with_residency', {
			modelPath: '/models/alpha.gguf',
			gpuDevice: null,
			noGpu: false,
			unloadTimeoutMinutes: 5,
		})

		// An older server has no field; the command serializes that as null.
		invokeMock.mockResolvedValueOnce({ residency: null, gpu_fallback: false })
		await expect(io().loadModel('/models/beta.gguf')).resolves.toBeNull()
	})

	const vadRequiringEngine = async (command: string) => {
		if (command === 'get_model_metadata') return { capabilities: { requires_vad: true, languages: ['ru'], language_detection: false } }
		if (command === 'get_models_folder') return 'C:/models'
		return { segments: [] }
	}

	it('supplies the selected VAD model to an engine that requires one', async () => {
		invokeMock.mockImplementation(vadRequiringEngine)
		const silero = tauriComparisonIo({ gpuDevice: null, noGpu: false, unloadTimeoutMinutes: 5 }, null, null, 'vibe-silero-vad-6.2.0')

		await silero.transcribe('/models/gigaam.gguf', '/rec/clip.wav', 'ru')

		expect(invokeMock).toHaveBeenCalledWith('transcribe', {
			options: { path: '/rec/clip.wav', lang: 'ru', vad_model: `C:/models/${config.vadModelFilename}` },
		})
	})

	it('supplies the default Nemotron-3 VAD when the selection names no entry', async () => {
		invokeMock.mockImplementation(vadRequiringEngine)

		await io().transcribe('/models/gigaam.gguf', '/rec/clip.wav', 'ru')

		expect(invokeMock).toHaveBeenCalledWith('transcribe', {
			options: { path: '/rec/clip.wav', lang: 'ru', vad_model: 'C:/models/nemotron-3-diarization-Q8_0.gguf' },
		})
	})

	it('leaves a missing VAD file out instead of naming a path that cannot open', async () => {
		invokeMock.mockImplementation(vadRequiringEngine)
		const model = await import('~/lib/model')
		vi.mocked(model.isModelFileUsable).mockResolvedValueOnce(false)

		await io().transcribe('/models/gigaam.gguf', '/rec/clip.wav', 'ru')

		// The option is omitted, exactly as the queue omits an unusable detector.
		expect(invokeMock).toHaveBeenCalledWith('transcribe', {
			options: { path: '/rec/clip.wav', lang: 'ru' },
		})
	})

	it('leaves an engine without the requirement on the plain options', async () => {
		invokeMock.mockImplementation(async (command: string) => {
			if (command === 'get_model_metadata') return { capabilities: { requires_vad: false, languages: ['ru'], language_detection: false } }
			return { segments: [] }
		})

		await io().transcribe('/models/whisper.gguf', '/rec/clip.wav', 'ru')

		expect(invokeMock).toHaveBeenCalledWith('transcribe', { options: { path: '/rec/clip.wav', lang: 'ru' } })
	})

	it('runs a single-language model in its own language instead of the global one', async () => {
		// The server rejects a language the model does not support; the main flow coerces it, and
		// a comparison must too, or a working model fails its run.
		invokeMock.mockImplementation(async (command: string) => {
			if (command === 'get_model_metadata') return { capabilities: { requires_vad: false, languages: ['ru'], language_detection: false } }
			return { segments: [] }
		})

		await io().transcribe('/models/gigaam.gguf', '/rec/clip.wav', 'en')

		expect(invokeMock).toHaveBeenCalledWith('transcribe', { options: { path: '/rec/clip.wav', lang: 'ru' } })
	})

	it('adds the separation model to the options when the comparison asks for speakers', async () => {
		invokeMock.mockImplementation(async (command: string) => {
			if (command === 'get_model_metadata') return { capabilities: { requires_vad: false, languages: ['ru'], language_detection: false } }
			return { segments: [] }
		})
		const withDiarize = tauriComparisonIo({ gpuDevice: null, noGpu: false, unloadTimeoutMinutes: 5 }, null, 'C:/models/speakers.gguf')

		await withDiarize.transcribe('/models/whisper.gguf', '/rec/clip.wav', 'ru')

		expect(invokeMock).toHaveBeenCalledWith('transcribe', {
			options: { path: '/rec/clip.wav', lang: 'ru', diarize_model: 'C:/models/speakers.gguf' },
		})
	})

	it('renders the speaker labels the results window shows when separation is on', async () => {
		const renderExportMock = renderExport as unknown as ReturnType<typeof vi.fn>
		renderExportMock.mockResolvedValue('# rendered')
		const withDiarize = tauriComparisonIo({ gpuDevice: null, noGpu: false, unloadTimeoutMinutes: 5 }, null, 'C:/models/speakers.gguf')

		await withDiarize.renderMarkdown('Alpha', [])

		expect(renderExportMock).toHaveBeenCalledWith(
			'md',
			expect.anything(),
			expect.objectContaining({ showSpeakers: true, speakerLabel: expect.any(String) }),
		)
	})

	it('still transcribes when the model metadata cannot be read', async () => {
		invokeMock.mockImplementation(async (command: string) => {
			if (command === 'get_model_metadata') throw new Error('unreadable header')
			return { segments: [] }
		})

		await io().transcribe('/models/odd.gguf', '/rec/clip.wav', 'ru')

		expect(invokeMock).toHaveBeenCalledWith('transcribe', { options: { path: '/rec/clip.wav', lang: 'ru' } })
	})
})

describe('folder naming', () => {
	const date = new Date(2024, 4, 6, 7, 8, 9)

	it('stamps local time as YYYY-MM-DD_HH-MM-SS', () => {
		expect(comparisonStamp(date)).toBe(stamp)
	})

	it('sanitizes a Windows-hostile input name and trims the media extension', () => {
		const name = comparisonFolderName('my/recording?: 2024.wav', date)

		expect(name).toBe(`${stamp}-my-recording-- 2024`)
		expect(name).not.toMatch(/[/\\?%*:|"<>]/)
	})
})

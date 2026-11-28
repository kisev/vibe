import { beforeEach, describe, expect, it, vi } from 'vitest'

const askMock = vi.hoisted(() => vi.fn())
const invokeMock = vi.hoisted(() => vi.fn())
const joinMock = vi.hoisted(() => vi.fn(async (dir: string, name: string) => `${dir}/${name}`))
const isUsableMock = vi.hoisted(() => vi.fn())
const downloadMock = vi.hoisted(() => vi.fn())
const deleteMock = vi.hoisted(() => vi.fn())

vi.mock('@tauri-apps/plugin-dialog', () => ({ ask: askMock }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }))
vi.mock('@tauri-apps/api/path', () => ({ join: joinMock }))
vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() } }))
vi.mock('~/paraglide/messages.js', () => ({ m: new Proxy({}, { get: (_t, key: string) => () => key }) }))
const catalogState = vi.hoisted(() => ({ unresolved: false }))
vi.mock('~/lib/catalog', async (importOriginal) => {
	const actual = await importOriginal<typeof import('~/lib/catalog')>()
	return {
		...actual,
		diarizationFileFor: (id: string | null | undefined, models?: Parameters<typeof actual.diarizationFileFor>[1]) =>
			catalogState.unresolved ? undefined : actual.diarizationFileFor(id, models),
	}
})

vi.mock('~/lib/model', () => ({
	isModelFileUsable: isUsableMock,
	downloadModel: downloadMock,
	deleteModelFile: deleteMock,
}))

import { runDiarizationMigration, sweepLegacyDiarizationFiles } from './diarization-migration'
import { catalogFileOf, diarizationEntryFor, fileUrl } from '~/lib/catalog'
import * as config from '~/lib/config'

const disable = vi.fn()
const DEFAULT_ID = config.defaultDiarizationModelId

/** The catalog's own file and integrity for an entry: the migration downloads exactly this. */
function fileOf(id: string) {
	const entry = diarizationEntryFor(id)
	const file = entry ? catalogFileOf(entry) : undefined
	if (!entry || !file) throw new Error(`no file for ${id}`)
	return { entry, file }
}

beforeEach(() => {
	vi.clearAllMocks()
	catalogState.unresolved = false
	invokeMock.mockResolvedValue('C:/models')
})

describe('sweepLegacyDiarizationFiles', () => {
	it('sweeps the superseded artifacts when the current model is in place', async () => {
		isUsableMock.mockResolvedValue(true)

		await sweepLegacyDiarizationFiles(DEFAULT_ID)

		expect(deleteMock).toHaveBeenCalledTimes(config.legacyDiarizationFilenames.length)
		for (const filename of config.legacyDiarizationFilenames) {
			expect(deleteMock).toHaveBeenCalledWith(`C:/models/${filename}`)
		}
		expect(deleteMock).not.toHaveBeenCalledWith(`C:/models/${config.diarizeModelFilename}`)
	})

	it('leaves the folder alone when the current model is not usable', async () => {
		// Without the replacement in place the legacy files are still the only ones the engine
		// could use, so the sweep must not touch them.
		isUsableMock.mockResolvedValue(false)

		await sweepLegacyDiarizationFiles(DEFAULT_ID)

		expect(deleteMock).not.toHaveBeenCalled()
	})
})

describe('runDiarizationMigration', () => {
	it('does nothing when speaker detection is off', async () => {
		expect(await runDiarizationMigration(false, DEFAULT_ID, disable)).toBe('not-needed')
		expect(invokeMock).not.toHaveBeenCalled()
	})

	it('keeps the current model and sweeps the superseded artifacts', async () => {
		isUsableMock.mockResolvedValue(true)
		expect(await runDiarizationMigration(true, DEFAULT_ID, disable)).toBe('installed')
		expect(askMock).not.toHaveBeenCalled()
		expect(downloadMock).not.toHaveBeenCalled()
		expect(deleteMock).toHaveBeenCalledTimes(config.legacyDiarizationFilenames.length)
		expect(deleteMock).not.toHaveBeenCalledWith(`C:/models/${config.diarizeModelFilename}`)
	})

	it('disables the preference with a notice when the download is declined', async () => {
		isUsableMock.mockResolvedValue(false)
		askMock.mockResolvedValue(false)
		expect(await runDiarizationMigration(true, DEFAULT_ID, disable)).toBe('declined')
		expect(downloadMock).not.toHaveBeenCalled()
		expect(disable).toHaveBeenCalledOnce()
	})

	it('disables the preference when the download fails', async () => {
		isUsableMock.mockResolvedValue(false)
		askMock.mockResolvedValue(true)
		downloadMock.mockResolvedValue(null)
		expect(await runDiarizationMigration(true, DEFAULT_ID, disable)).toBe('declined')
		expect(disable).toHaveBeenCalledOnce()
	})

	it('revalidates a switched selection against its own file, not the default entry', async () => {
		const switched = 'diar_streaming_sortformer_4spk-v2.1'
		const { file } = fileOf(switched)
		isUsableMock.mockImplementation(async (path: string) => path.endsWith(file.filename))
		expect(await runDiarizationMigration(true, switched, disable)).toBe('installed')
		expect(askMock).not.toHaveBeenCalled()
		expect(isUsableMock).toHaveBeenCalledWith(`C:/models/${file.filename}`)
	})

	it('leaves the preference alone when the catalog resolves no file', async () => {
		// A catalog condition (entry gated out, file missing from the data) is not a refusal: the
		// request path already drops a missing model, and the choice must survive.
		catalogState.unresolved = true
		expect(await runDiarizationMigration(true, DEFAULT_ID, disable)).toBe('unresolved')
		expect(disable).not.toHaveBeenCalled()
		expect(askMock).not.toHaveBeenCalled()
	})

	it('disables the preference when the download rejects instead of returning', async () => {
		// A network failure throws out of `downloadModel`; it must not become an unhandled rejection.
		isUsableMock.mockResolvedValue(false)
		askMock.mockResolvedValue(true)
		downloadMock.mockRejectedValue(new Error('offline'))
		expect(await runDiarizationMigration(true, DEFAULT_ID, disable)).toBe('declined')
		expect(disable).toHaveBeenCalledOnce()
	})

	it('downloads the replacement and removes every legacy artifact', async () => {
		isUsableMock.mockResolvedValue(false)
		askMock.mockResolvedValue(true)
		downloadMock.mockResolvedValue('C:/models/nemotron-3-diarization-Q8_0.gguf')
		expect(await runDiarizationMigration(true, DEFAULT_ID, disable)).toBe('migrated')
		const { entry, file } = fileOf(DEFAULT_ID)
		expect(downloadMock).toHaveBeenCalledWith(
			{ url: fileUrl(entry, file), size: file.size, sha256: file.sha256 },
			{ displayName: file.filename },
		)
		expect(deleteMock).toHaveBeenCalledTimes(config.legacyDiarizationFilenames.length)
		for (const filename of config.legacyDiarizationFilenames) {
			expect(deleteMock).toHaveBeenCalledWith(`C:/models/${filename}`)
		}
		expect(disable).not.toHaveBeenCalled()
	})

	it('a cleanup failure does not fail the migration', async () => {
		isUsableMock.mockResolvedValue(false)
		askMock.mockResolvedValue(true)
		downloadMock.mockResolvedValue('C:/models/nemotron-3-diarization-Q8_0.gguf')
		deleteMock.mockRejectedValue(new Error('refused'))
		expect(await runDiarizationMigration(true, DEFAULT_ID, disable)).toBe('migrated')
	})
})

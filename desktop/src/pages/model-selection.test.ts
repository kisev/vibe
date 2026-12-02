import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ensureSelectedSupportModels } from './model-selection'

const mocks = vi.hoisted(() => ({
	invoke: vi.fn(),
	getModelsFolder: vi.fn(),
	downloadModel: vi.fn(),
	isModelFileUsable: vi.fn(),
}))

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/path', () => ({ join: async (...parts: string[]) => parts.join('/') }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ ask: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('~/lib/model', () => ({
	downloadModel: mocks.downloadModel,
	getModelsFolder: mocks.getModelsFolder,
	isModelFileUsable: mocks.isModelFileUsable,
	requiresVad: () => false,
}))
vi.mock('~/lib/vad', () => ({ ensureVadModel: vi.fn() }))

/** Files the mocked downloads have landed, so a usability check answers like the disk would. */
let landed: Set<string>

beforeEach(() => {
	for (const mock of Object.values(mocks)) mock.mockReset()
	landed = new Set()
	mocks.getModelsFolder.mockResolvedValue('/models')
	mocks.downloadModel.mockImplementation(async (_request, options) => {
		const path = options?.replacePath ?? '/models/model.gguf'
		landed.add(path)
		return path
	})
	mocks.isModelFileUsable.mockImplementation(async (path: string) => landed.has(path))
})

const SELECTED = {
	diarizationModelId: 'nemotron-3-diarization',
	embeddingModelId: 'nvidia-titanet-large',
	vadModelId: 'nemotron-3-vad',
	diarizeEnabled: true,
	voiceMemoryEnabled: true,
}

describe('the selected support models', () => {
	it('downloads nothing when both defaults are already on disk', async () => {
		mocks.isModelFileUsable.mockResolvedValue(true)

		await ensureSelectedSupportModels(SELECTED)

		expect(mocks.isModelFileUsable).toHaveBeenCalledWith('/models/nemotron-3-diarization-Q8_0.gguf')
		expect(mocks.isModelFileUsable).toHaveBeenCalledWith('/models/titanet-large-F16.gguf')
		expect(mocks.downloadModel).not.toHaveBeenCalled()
	})

	it('downloads the default diarization and voice-profile models with the catalog integrity', async () => {

		await ensureSelectedSupportModels(SELECTED)

		expect(mocks.downloadModel).toHaveBeenCalledTimes(2)
		expect(mocks.downloadModel).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				url: 'https://huggingface.co/vibe-app/nemotron-3-diarization-gguf/resolve/d14499eb418d31d9a6d02f585705d4787f42243d/nemotron-3-diarization-Q8_0.gguf',
				size: 108_541_632,
				sha256: 'a25f026847d765c8661fd5095c73a0e5f20d310dcb8249c654e3828592a2fc73',
			}),
			expect.objectContaining({ displayName: 'nemotron-3-diarization-Q8_0.gguf', replacePath: '/models/nemotron-3-diarization-Q8_0.gguf' }),
		)
		expect(mocks.downloadModel).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				url: expect.stringContaining('titanet-large-F16.gguf'),
				size: 44_486_752,
				sha256: 'b3927529c18ddf76fa17a6c64c7b93736691058c9d9bba84c99c638510cc3317',
			}),
			expect.objectContaining({ displayName: 'titanet-large-F16.gguf', replacePath: '/models/titanet-large-F16.gguf' }),
		)
	})

	it('keeps going when one selected download fails', async () => {
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
		mocks.downloadModel.mockRejectedValueOnce(new Error('offline'))

		await expect(ensureSelectedSupportModels(SELECTED)).resolves.toBeUndefined()

		// The VAD download failed, so the diarization file (the same model) is fetched
		// on its own turn, then the embedding: three transfers, the last one Titanet.
		expect(mocks.downloadModel).toHaveBeenCalledTimes(3)
		expect(mocks.downloadModel).toHaveBeenLastCalledWith(
			expect.objectContaining({ url: expect.stringContaining('titanet-large-F16.gguf') }),
			expect.objectContaining({ displayName: 'titanet-large-F16.gguf' }),
		)
		expect(errors).toHaveBeenCalledWith(expect.stringContaining('failed to download the selected vad model'), expect.any(Error))
		errors.mockRestore()
	})

	it('downloads the selected entry, not the default one, after a switch', async () => {

		await ensureSelectedSupportModels({ ...SELECTED, diarizationModelId: 'diar_streaming_sortformer_4spk-v2.1' })

		// The VAD (Nemotron-3) lands first, then the switched diarization entry, then Titanet.
		expect(mocks.downloadModel).toHaveBeenCalledTimes(3)
		expect(mocks.downloadModel).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({ url: expect.stringContaining('diar_streaming_sortformer_4spk-v2.1-Q8_0.gguf') }),
			expect.objectContaining({ displayName: 'diar_streaming_sortformer_4spk-v2.1-Q8_0.gguf' }),
		)
	})

	it('skips an id the catalog does not know instead of installing an arbitrary entry', async () => {

		await ensureSelectedSupportModels({ ...SELECTED, embeddingModelId: 'retired-model' })

		expect(mocks.downloadModel).toHaveBeenCalledTimes(1)
		expect(mocks.downloadModel).toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringContaining('nemotron') }), expect.anything())
	})

	it('falls back to the default diarization entry, as the request resolver does', async () => {

		await ensureSelectedSupportModels({ ...SELECTED, diarizationModelId: '' })

		expect(mocks.downloadModel).toHaveBeenCalledWith(
			expect.objectContaining({ url: expect.stringContaining('nemotron-3-diarization-Q8_0.gguf') }),
			expect.anything(),
		)
	})

	it('installs the VAD alone when both speaker roles are switched off', async () => {
		await ensureSelectedSupportModels({ ...SELECTED, diarizeEnabled: false, voiceMemoryEnabled: false })

		// Every bounded speech-to-text model needs the VAD, whatever the speaker switches say.
		expect(mocks.downloadModel).toHaveBeenCalledTimes(1)
		expect(mocks.downloadModel).toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringContaining('nemotron-3-diarization-Q8_0.gguf') }), expect.anything())
	})

	it('installs the VAD entry the selection names', async () => {
		await ensureSelectedSupportModels({ ...SELECTED, vadModelId: 'vibe-silero-vad-6.2.0', diarizeEnabled: false, voiceMemoryEnabled: false })

		expect(mocks.downloadModel).toHaveBeenCalledTimes(1)
		expect(mocks.downloadModel).toHaveBeenCalledWith(
			expect.objectContaining({ url: expect.stringContaining('ggml-silero-v6.2.0.bin') }),
			expect.objectContaining({ displayName: 'ggml-silero-v6.2.0.bin', replacePath: '/models/ggml-silero-v6.2.0.bin' }),
		)
	})

	it('installs only the enabled role when the other is off', async () => {
		await ensureSelectedSupportModels({ ...SELECTED, voiceMemoryEnabled: false })

		// The VAD and the diarization model are the same file: one transfer serves both.
		expect(mocks.downloadModel).toHaveBeenCalledTimes(1)
		expect(mocks.downloadModel).toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringContaining('nemotron') }), expect.anything())
	})

	it('starts nothing when the setup was already cancelled', async () => {
		await ensureSelectedSupportModels(SELECTED, () => true)

		expect(mocks.isModelFileUsable).not.toHaveBeenCalled()
		expect(mocks.downloadModel).not.toHaveBeenCalled()
	})

	it('does not start the next transfer after a cancel during the first', async () => {
		let cancelled = false
		mocks.downloadModel.mockImplementationOnce(async () => {
			cancelled = true
			return '/models/nemotron-3-diarization-Q8_0.gguf'
		})

		await ensureSelectedSupportModels(SELECTED, () => cancelled)

		expect(mocks.downloadModel).toHaveBeenCalledTimes(1)
	})

	it('stays quiet when the models folder cannot be resolved', async () => {
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
		mocks.getModelsFolder.mockRejectedValue(new Error('no folder'))

		await expect(ensureSelectedSupportModels(SELECTED)).resolves.toBeUndefined()

		expect(mocks.downloadModel).not.toHaveBeenCalled()
		expect(errors).toHaveBeenCalled()
		errors.mockRestore()
	})
})

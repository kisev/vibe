// @vitest-environment jsdom

import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
	invoke: vi.fn(),
	ask: vi.fn(),
	isUsable: vi.fn(),
	setDiarizeEnabled: vi.fn(),
	preference: { diarizationModelId: '', setDiarizeEnabled: vi.fn() },
	progress: { setMessage: vi.fn(), setOpen: vi.fn(), setProgress: vi.fn() },
}))

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/path', () => ({ join: async (dir: string, name: string) => `${dir}/${name}` }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ ask: mocks.ask }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))
vi.mock('~/lib/model', () => ({ isModelFileUsable: mocks.isUsable }))
vi.mock('~/providers/preference', () => ({ usePreferenceProvider: () => mocks.preference }))
vi.mock('~/providers/toast', () => ({ useToastProvider: () => mocks.progress }))

import { useModelGates } from './model-gates'

beforeEach(() => {
	for (const mock of [mocks.invoke, mocks.ask, mocks.isUsable]) mock.mockReset()
	mocks.invoke.mockResolvedValue('C:/models')
	mocks.isUsable.mockResolvedValue(false)
	mocks.ask.mockResolvedValue(true)
	mocks.preference.diarizationModelId = ''
	mocks.preference.setDiarizeEnabled = mocks.setDiarizeEnabled
})

describe('turning speaker recognition on', () => {
	it('installs the selected entry, not the default one', async () => {
		mocks.preference.diarizationModelId = 'diar_streaming_sortformer_4spk-v2.1'
		const { result } = renderHook(() => useModelGates())

		await act(() => result.current.toggleDiarization(true))

		expect(mocks.isUsable).toHaveBeenCalledWith('C:/models/diar_streaming_sortformer_4spk-v2.1-Q8_0.gguf')
		expect(mocks.invoke).toHaveBeenCalledWith(
			'download_model',
			expect.objectContaining({
				path: 'C:/models/diar_streaming_sortformer_4spk-v2.1-Q8_0.gguf',
				url: expect.stringContaining('diar_streaming_sortformer_4spk-v2.1-Q8_0.gguf'),
			}),
		)
		expect(mocks.setDiarizeEnabled).toHaveBeenCalledWith(true)
	})

	it('falls back to the default entry when the stored id names none', async () => {
		mocks.preference.diarizationModelId = 'retired-model'
		const { result } = renderHook(() => useModelGates())

		await act(() => result.current.toggleDiarization(true))

		// The request would fall back to the default entry too, so that is the file to install.
		expect(mocks.isUsable).toHaveBeenCalledWith('C:/models/nemotron-3-diarization-Q8_0.gguf')
		expect(mocks.setDiarizeEnabled).toHaveBeenCalledWith(true)
	})

	it('leaves the switch off when the download is declined', async () => {
		mocks.ask.mockResolvedValue(false)
		const { result } = renderHook(() => useModelGates())

		await act(() => result.current.toggleDiarization(true))

		expect(mocks.invoke).not.toHaveBeenCalledWith('download_model', expect.anything())
		expect(mocks.setDiarizeEnabled).not.toHaveBeenCalled()
	})
})

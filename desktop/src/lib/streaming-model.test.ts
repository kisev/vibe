import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	getModelsFolder: vi.fn(),
	listInstalledModels: vi.fn(),
	downloadModel: vi.fn(),
	getModelDisplayName: vi.fn((name: string) => name),
}))

vi.mock('./model', () => mocks)
vi.mock('./downloads', () => ({ subscribeDownloads: () => () => {}, downloadSnapshot: () => ({ count: 0 }) }))

import { downloadStreamingModel, preferredStreamingModel, resolveStreamingModel, streamingModels } from './streaming-model'

beforeEach(() => {
	mocks.getModelsFolder.mockReset().mockResolvedValue('/models')
	mocks.listInstalledModels.mockReset().mockResolvedValue([])
	mocks.downloadModel.mockReset()
	mocks.getModelDisplayName.mockClear()
})

function installed(name: string) {
	return { name, path: `/models/${name}`, valid: true, reason: null }
}

describe('the streaming model gate', () => {
	it('prefers the named small streaming model', () => {
		expect(preferredStreamingModel()?.id).toBe('nemotron-3.5-asr-streaming-0.6b')
		expect(streamingModels().every((model) => model.capabilities.streaming)).toBe(true)
	})

	it('resolves an installed streaming file', async () => {
		mocks.listInstalledModels.mockResolvedValue([installed('nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf')])
		const resolved = await resolveStreamingModel()
		expect(resolved?.model.id).toBe('nemotron-3.5-asr-streaming-0.6b')
		expect(resolved?.quant).toBe('Q8_0')
		expect(resolved?.path).toBe('/models/nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf')
	})

	it('falls back to another installed streaming model', async () => {
		mocks.listInstalledModels.mockResolvedValue([installed('moonshine-streaming-tiny-Q8_0.gguf')])
		const resolved = await resolveStreamingModel()
		expect(resolved?.model.id).toBe('moonshine-streaming-tiny')
	})

	it('ignores an installed file that failed its integrity check', async () => {
		mocks.listInstalledModels.mockResolvedValue([{ ...installed('nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf'), valid: false }])
		expect(await resolveStreamingModel()).toBeNull()
	})

	it('stays missing when no streaming file is usable', async () => {
		expect(await resolveStreamingModel()).toBeNull()
	})

	it('treats a folder lookup failure as missing instead of crashing the panel', async () => {
		mocks.getModelsFolder.mockRejectedValue(new Error('no folder'))
		expect(await resolveStreamingModel()).toBeNull()
	})
})

describe('downloading the offered model', () => {
	it('downloads the preferred entry with its pinned integrity', async () => {
		mocks.downloadModel.mockResolvedValue('/models/nemotron.gguf')
		const model = preferredStreamingModel()
		expect(model).not.toBeNull()
		const path = await downloadStreamingModel(model)
		expect(path).toBe('/models/nemotron.gguf')
		const [source] = mocks.downloadModel.mock.calls[0]
		expect(source.url).toContain(model!.repository)
		expect(source.size).toBe(model!.files.Q8_0.size)
		expect(source.sha256).toMatch(/^[0-9a-f]{64}$/)
	})

	it('does nothing when the catalog has no streaming entry', async () => {
		expect(await downloadStreamingModel(null)).toBeNull()
		expect(mocks.downloadModel).not.toHaveBeenCalled()
	})
})

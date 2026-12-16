// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '~/components/ui/tooltip'
import { m } from '~/paraglide/messages.js'

const mocks = vi.hoisted(() => {
	const setDiarizationModelId = vi.fn()
	const setEmbeddingModelId = vi.fn()
	return {
		invoke: vi.fn(),
		isUsable: vi.fn(),
		downloadModel: vi.fn(),
		deleteModelFile: vi.fn(),
		openPath: vi.fn(),
		setDiarizationModelId,
		setEmbeddingModelId,
		preference: {
			diarizeEnabled: true,
			diarizationModelId: 'nemotron-3-diarization',
			vadModelId: 'nemotron-3-vad',
			embeddingModelId: 'nvidia-titanet-large',
			setDiarizationModelId,
			setEmbeddingModelId,
		},
	}
})

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/path', () => ({ join: async (dir: string, name: string) => `${dir}/${name}` }))
vi.mock('~/lib/model', () => ({
	isModelFileUsable: mocks.isUsable,
	downloadModel: mocks.downloadModel,
	deleteModelFile: mocks.deleteModelFile,
	getModelDisplayName: (filename: string) => filename,
}))
vi.mock('~/lib/downloads', () => ({
	downloadSnapshot: () => ({ count: 0, latest: null }),
	subscribeDownloads: () => () => {},
}))
vi.mock('~/lib/app', () => ({ openPath: mocks.openPath }))
vi.mock('~/providers/preference', () => ({ usePreferenceProvider: () => mocks.preference }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { ModelsDiarizationSection } from './models-speaker'

const nemotron = 'NVIDIA Nemotron-3-Diarization Q8_0'
const sortformer = 'Streaming Sortformer 4-Speaker v2.1'
const nemotronFile = 'nemotron-3-diarization-Q8_0.gguf'
const sortformerFile = 'diar_streaming_sortformer_4spk-v2.1-Q8_0.gguf'

beforeEach(() => {
	mocks.invoke.mockResolvedValue('C:/models')
	mocks.preference.diarizationModelId = 'nemotron-3-diarization'
	mocks.preference.embeddingModelId = 'nvidia-titanet-large'
})

afterEach(() => {
	cleanup()
	for (const value of Object.values(mocks)) {
		if (typeof value === 'function' && 'mockClear' in value) value.mockClear()
	}
})

function renderSection() {
	return render(
		<TooltipProvider>
			<ModelsDiarizationSection />
		</TooltipProvider>,
	)
}

describe('diarization section', () => {
	it('lists only diarization models and marks the active one', async () => {
		mocks.isUsable.mockResolvedValue(true)
		renderSection()

		expect(await screen.findByText(nemotron)).toBeTruthy()
		expect(screen.getByText(sortformer)).toBeTruthy()
		expect(screen.getByText(m.catalogActive())).toBeTruthy()
		// Role filtering: no speech-to-text or embedding entries leak in.
		expect(screen.queryByText('Parakeet Unified English 0.6B')).toBeNull()
		expect(screen.queryByText('NVIDIA TitaNet-Large (speaker embedding)')).toBeNull()
	})

	it('selects another installed diarization model from its row', async () => {
		// Nemotron is selected but not installed; Sortformer is installed and selectable.
		mocks.isUsable.mockImplementation(async (path: string) => path.endsWith(sortformerFile))
		const user = userEvent.setup()
		renderSection()

		await user.click(await screen.findByRole('button', { name: m.catalogUse() }))
		expect(mocks.setDiarizationModelId).toHaveBeenCalledWith('diar_streaming_sortformer_4spk-v2.1')
	})

	it('marks the default entry active when the stored id names no catalog entry', async () => {
		// The request falls back to the default entry; the page must mark that same file, or the
		// one in use would look unselected and stay deletable.
		mocks.preference.diarizationModelId = 'retired-model'
		mocks.isUsable.mockResolvedValue(true)
		renderSection()

		expect(await screen.findByText(m.catalogActive())).toBeTruthy()
		const remove = screen.getByRole('button', { name: m.catalogActive() }) as HTMLButtonElement
		expect(remove.disabled).toBe(true)
	})

	it('keeps a missing selected file marked and offers its download', async () => {
		mocks.isUsable.mockResolvedValue(false)
		mocks.downloadModel.mockResolvedValue(`C:/models/${nemotronFile}`)
		const user = userEvent.setup()
		renderSection()

		// The selection is named, but "Active" waits for the file: missing and active at once
		// is the contradiction the first manual run reported.
		expect(await screen.findByText(m.catalogSelectedNotDownloaded())).toBeTruthy()
		expect(screen.queryByText(m.catalogActive())).toBeNull()
		expect(screen.queryByRole('button', { name: m.catalogUse() })).toBeNull()

		// The active row sorts first, so the first download is the selected Nemotron file.
		await user.click(screen.getAllByRole('button', { name: m.downloadModel() })[0]!)
		expect(mocks.downloadModel).toHaveBeenCalledWith(
			{
				url: 'https://huggingface.co/vibe-app/nemotron-3-diarization-gguf/resolve/d14499eb418d31d9a6d02f585705d4787f42243d/nemotron-3-diarization-Q8_0.gguf',
				size: 108_541_632,
				sha256: 'a25f026847d765c8661fd5095c73a0e5f20d310dcb8249c654e3828592a2fc73',
			},
			{ displayName: nemotronFile },
		)
	})

	it('cannot delete the shared file the VAD role still resolves to', async () => {
		// Diarization uses Sortformer, VAD uses Nemotron: the inactive Nemotron row
		// must not take the active VAD's file with it.
		mocks.preference.diarizationModelId = 'diar_streaming_sortformer_4spk-v2.1'
		mocks.preference.vadModelId = 'nemotron-3-vad'
		mocks.isUsable.mockImplementation(async (path: string) => path.endsWith(sortformerFile) || path.endsWith(nemotronFile))
		renderSection()

		await screen.findByText(nemotron)
		expect(screen.queryAllByRole('button', { name: m.catalogDeleteModel() })).toHaveLength(0)
		const protectedRow = screen.getByRole('button', { name: m.catalogInUseByRole() }) as HTMLButtonElement
		expect(protectedRow.disabled).toBe(true)
	})

	it('reveals an installed model in the models folder', async () => {
		mocks.isUsable.mockImplementation(async (path: string) => path.endsWith(nemotronFile))
		const user = userEvent.setup()
		renderSection()

		await user.click(await screen.findByRole('button', { name: m.showInFolder() }))
		expect(mocks.openPath).toHaveBeenCalledWith({ name: nemotronFile, path: `C:/models/${nemotronFile}` })
	})
})

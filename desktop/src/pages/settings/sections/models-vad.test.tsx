// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '~/components/ui/tooltip'
import { m } from '~/paraglide/messages.js'

const mocks = vi.hoisted(() => {
	const setVadModelId = vi.fn()
	return {
		invoke: vi.fn(),
		isUsable: vi.fn(),
		downloadModel: vi.fn(),
		deleteModelFile: vi.fn(),
		openPath: vi.fn(),
		setVadModelId,
		preference: {
			vadModelId: 'nemotron-3-vad',
			setVadModelId,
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

import { ModelsVadSection } from './models-vad'

const nemotron = 'Nemotron-3 (voice activity)'
const silero = 'Silero VAD v6.2.0'
const nemotronFile = 'nemotron-3-diarization-Q8_0.gguf'
const sileroFile = 'ggml-silero-v6.2.0.bin'

beforeEach(() => {
	mocks.invoke.mockResolvedValue('C:/models')
	mocks.preference.vadModelId = 'nemotron-3-vad'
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
			<ModelsVadSection />
		</TooltipProvider>,
	)
}

describe('voice activity section', () => {
	it('lists only VAD models and marks the active one', async () => {
		mocks.isUsable.mockResolvedValue(true)
		renderSection()

		expect(await screen.findByText(nemotron)).toBeTruthy()
		expect(screen.getByText(silero)).toBeTruthy()
		expect(screen.getByText(m.catalogActive())).toBeTruthy()
		// Role filtering: no speech-to-text, diarization or embedding entries leak in, and the
		// diarization model that shares the default VAD's file is not listed a second time.
		expect(screen.queryByText('Parakeet Unified English 0.6B')).toBeNull()
		expect(screen.queryByText('NVIDIA Nemotron-3-Diarization Q8_0')).toBeNull()
		expect(screen.queryByText('NVIDIA TitaNet-Large (speaker embedding)')).toBeNull()
	})

	it('selects another installed VAD from its row', async () => {
		// Nemotron is selected but not installed; Silero is installed and selectable.
		mocks.isUsable.mockImplementation(async (path: string) => path.endsWith(sileroFile))
		const user = userEvent.setup()
		renderSection()

		await user.click(await screen.findByRole('button', { name: m.catalogUse() }))
		expect(mocks.setVadModelId).toHaveBeenCalledWith('vibe-silero-vad-6.2.0')
	})

	it('marks the default entry active when the stored id names no catalog entry', async () => {
		// The request falls back to the default entry; the page must mark that same file, or the
		// one in use would look unselected and stay deletable.
		mocks.preference.vadModelId = 'retired-vad'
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
		// would be the same contradiction the diarization section had.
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

	it('tells the diarization section when the shared file lands', async () => {
		// The default VAD is the diarization model's file: a download here must re-check that
		// section too, or it keeps showing the model as missing until the window regains focus.
		mocks.isUsable.mockResolvedValue(false)
		mocks.downloadModel.mockResolvedValue(`C:/models/${nemotronFile}`)
		const changed = vi.fn()
		window.addEventListener('vibe:diarize-model-changed', changed)
		const user = userEvent.setup()
		try {
			renderSection()
			// The selected row sorts first: its download lands the shared file.
			await user.click((await screen.findAllByRole('button', { name: m.downloadModel() }))[0]!)
			await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1))
		} finally {
			window.removeEventListener('vibe:diarize-model-changed', changed)
		}
	})

	it('cannot delete the file the diarization role still resolves to', async () => {
		// The default VAD is the diarization model's own file. With Silero selected here, the
		// Nemotron row would otherwise offer a delete that silently takes diarization with it.
		mocks.preference.vadModelId = 'vibe-silero-vad-6.2.0'
		mocks.isUsable.mockResolvedValue(true)
		renderSection()

		await screen.findByText(nemotron)
		// Silero is active and Nemotron is the diarization file: no row here offers a delete.
		// The protected row names its own reason instead of claiming to be active.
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

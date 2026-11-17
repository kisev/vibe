// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '~/components/ui/tooltip'
import { m } from '~/paraglide/messages.js'

const mocks = vi.hoisted(() => {
	const setEmbeddingModelId = vi.fn()
	return {
		invoke: vi.fn(),
		isUsable: vi.fn(),
		downloadModel: vi.fn(),
		deleteModelFile: vi.fn(),
		openPath: vi.fn(),
		setEmbeddingModelId,
		preference: {
			diarizeEnabled: true,
			diarizationModelId: 'nemotron-3-diarization',
			embeddingModelId: 'nvidia-titanet-large',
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

import { defaultQuant, embeddingCatalog, fileUrl, sizeMb } from '~/lib/catalog'
import { ModelsVoiceProfilesSection } from './models-speaker'

const entry = embeddingCatalog().find((model) => model.id === 'nvidia-titanet-large')!
const file = entry.files[defaultQuant(entry)]
const size = `${sizeMb(file.size)} MB`

beforeEach(() => {
	mocks.invoke.mockResolvedValue('C:/models')
	mocks.preference.embeddingModelId = 'some-other-embedding'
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
			<ModelsVoiceProfilesSection />
		</TooltipProvider>,
	)
}

describe('voice profiles section', () => {
	it('lists only the embedding role and marks the installed file', async () => {
		mocks.isUsable.mockImplementation(async (path: string) => path.endsWith(file.filename))
		renderSection()

		expect(await screen.findByText(entry.name)).toBeTruthy()
		expect(screen.getByText(new RegExp(`F16 · ${size}`))).toBeTruthy()
		expect(screen.getByText(m.catalogInstalled())).toBeTruthy()
		expect(mocks.isUsable).toHaveBeenCalledWith(`C:/models/${file.filename}`)
		// Role filtering: no speech-to-text or diarization entries leak in.
		expect(screen.queryByText('Parakeet Unified English 0.6B')).toBeNull()
		expect(screen.queryByText('NVIDIA Nemotron-3-Diarization Q8_0')).toBeNull()
	})

	it('selects the embedding model from its row', async () => {
		mocks.isUsable.mockImplementation(async (path: string) => path.endsWith(file.filename))
		const user = userEvent.setup()
		renderSection()

		await user.click(await screen.findByRole('button', { name: m.catalogUse() }))
		expect(mocks.setEmbeddingModelId).toHaveBeenCalledWith('nvidia-titanet-large')
	})

	it('offers the verified download when the file is missing', async () => {
		mocks.isUsable.mockResolvedValue(false)
		mocks.downloadModel.mockResolvedValue(`C:/models/${file.filename}`)
		const user = userEvent.setup()
		renderSection()

		await user.click(await screen.findByRole('button', { name: m.downloadModel() }))
		expect(mocks.downloadModel).toHaveBeenCalledWith(
			{ url: fileUrl(entry, file), size: file.size, sha256: file.sha256 },
			{ displayName: file.filename },
		)
	})

	it('reveals the installed file in the models folder', async () => {
		mocks.isUsable.mockImplementation(async (path: string) => path.endsWith(file.filename))
		const user = userEvent.setup()
		renderSection()

		await user.click(await screen.findByRole('button', { name: m.showInFolder() }))
		expect(mocks.openPath).toHaveBeenCalledWith({ name: file.filename, path: `C:/models/${file.filename}` })
	})
})

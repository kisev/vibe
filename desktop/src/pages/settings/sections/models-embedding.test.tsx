// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '~/components/ui/tooltip'
import { m } from '~/paraglide/messages.js'

const mocks = vi.hoisted(() => ({
	invoke: vi.fn(),
	isUsable: vi.fn(),
	downloadModel: vi.fn(),
	openPath: vi.fn(),
	setEmbeddingModelId: vi.fn(),
}))

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/path', () => ({ join: async (dir: string, name: string) => `${dir}/${name}` }))
vi.mock('~/lib/model', () => ({
	isModelFileUsable: mocks.isUsable,
	downloadModel: mocks.downloadModel,
	getModelDisplayName: (filename: string) => filename,
}))
vi.mock('~/lib/app', () => ({ openPath: mocks.openPath }))
vi.mock('~/lib/downloads', () => ({
	downloadSnapshot: () => ({ count: 0, latest: null }),
	subscribeDownloads: () => () => {},
}))
vi.mock('~/providers/preference', () => ({
	usePreferenceProvider: () => ({ embeddingModelId: 'nvidia-titanet-large', setEmbeddingModelId: mocks.setEmbeddingModelId }),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { CATALOG, defaultQuant, fileUrl, sizeMb } from '~/lib/catalog'
import { SpeakerEmbeddingModelGroup } from './models-speaker'

const entry = CATALOG.models.find((model) => model.id === 'nvidia-titanet-large')!
const file = entry.files[defaultQuant(entry)]
const size = `${sizeMb(file.size)} MB`

beforeEach(() => {
	mocks.invoke.mockResolvedValue('C:/models')
	mocks.isUsable.mockResolvedValue(true)
})

afterEach(() => {
	cleanup()
	for (const value of Object.values(mocks)) {
		if (typeof value === 'function' && 'mockClear' in value) value.mockClear()
	}
})

function renderGroup() {
	return render(
		<TooltipProvider>
			<SpeakerEmbeddingModelGroup />
		</TooltipProvider>,
	)
}

describe('speaker embedding model group', () => {
	it('names the active model with its size and reveals it installed', async () => {
		const user = userEvent.setup()
		renderGroup()

		expect(await screen.findByText(m.speakerEmbeddingInstalled())).toBeTruthy()
		expect(screen.getByText(entry.name)).toBeTruthy()
		expect(screen.getByText(size)).toBeTruthy()
		expect(mocks.isUsable).toHaveBeenCalledWith(`C:/models/${file.filename}`)
		expect(screen.queryByRole('button', { name: m.speakerEmbeddingDownload() })).toBeNull()

		await user.click(screen.getByRole('button', { name: m.speakerEmbeddingReveal() }))
		expect(mocks.openPath).toHaveBeenCalledWith({ name: entry.name, path: `C:/models/${file.filename}` })
	})

	it('offers the verified download when the file is missing and flips to installed', async () => {
		mocks.isUsable.mockResolvedValueOnce(false).mockResolvedValue(true)
		mocks.downloadModel.mockResolvedValue(`C:/models/${file.filename}`)
		const user = userEvent.setup()
		renderGroup()

		await user.click(await screen.findByRole('button', { name: m.speakerEmbeddingDownload() }))

		expect(mocks.downloadModel).toHaveBeenCalledWith(
			{ url: fileUrl(entry, file), size: file.size, sha256: file.sha256 },
			{ displayName: file.filename },
		)
		expect(await screen.findByText(m.speakerEmbeddingInstalled())).toBeTruthy()
	})

	it('stays on the download button when the download fails', async () => {
		mocks.isUsable.mockResolvedValue(false)
		mocks.downloadModel.mockRejectedValue(new Error('offline'))
		const user = userEvent.setup()
		renderGroup()

		await user.click(await screen.findByRole('button', { name: m.speakerEmbeddingDownload() }))

		expect(await screen.findByRole('button', { name: m.speakerEmbeddingDownload() })).toBeTruthy()
		expect(screen.queryByText(m.speakerEmbeddingInstalled())).toBeNull()
	})
})

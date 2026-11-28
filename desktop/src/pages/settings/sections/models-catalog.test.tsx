// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '~/components/ui/tooltip'
import { m } from '~/paraglide/messages.js'
import type { CatalogModel } from '~/lib/catalog'
import type { NamedPath } from '~/lib/types'
import type { SettingsViewModel } from './shared'
import { ModelsAsrSection, ModelsCatalogSection, type ModelsCatalogSectionProps } from './models-catalog'

const mocks = vi.hoisted(() => ({
	downloadModel: vi.fn(),
	deleteModelFile: vi.fn(),
	loadModels: vi.fn(),
	selectModel: vi.fn(),
	openSelectedModel: vi.fn(),
	isModelFileUsable: vi.fn(),
}))

vi.mock('~/lib/model', () => ({
	downloadModel: mocks.downloadModel,
	deleteModelFile: mocks.deleteModelFile,
	isModelFileUsable: mocks.isModelFileUsable,
	getFriendlyModelName: (name: string) => name,
	getModelDisplayName: (name: string) => name,
}))
vi.mock('~/lib/downloads', () => ({
	downloadSnapshot: () => ({ count: 0, latest: null }),
	subscribeDownloads: () => () => {},
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

// jsdom has no pointer-capture API; Radix's select calls it on the trigger.
beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false
	Element.prototype.releasePointerCapture ??= () => {}
	Element.prototype.setPointerCapture ??= () => {}
	Element.prototype.scrollIntoView ??= () => {}
})

afterEach(() => {
	cleanup()
	for (const mock of Object.values(mocks)) mock.mockClear()
})

function fixture(overrides: Partial<CatalogModel> = {}): CatalogModel {
	return {
		id: 'fixture-model',
		name: 'Fixture Model',
		description: 'A fixture model',
		repository: 'handy-computer/fixture-gguf',
		revision: 'abc123',
		license: 'cc-by-4.0',
		family: 'parakeet',
		parameters: '618M',
		languages: ['en'],
		capabilities: { streaming: true, translate: true, languageDetection: false, timestamps: true },
		quant: 'Q8_0',
		role: 'asr',
		curated: true,
		minEngine: '0.2.4',
		files: {
			Q8_0: { filename: 'fixture-Q8_0.gguf', size: 731_357_568, sha256: 'hash-q8' },
			Q4_K_M: { filename: 'fixture-Q4_K_M.gguf', size: 485_425_536, sha256: 'hash-q4' },
		},
		...overrides,
	}
}

function renderCatalog({
	models,
	installed = new Map(),
	filters = false,
	activeId,
	activePath,
	selectsByPath = false,
	onSelect = vi.fn(),
	onDownload = vi.fn(),
	onDelete = vi.fn(),
	onReveal = vi.fn(),
}: {
	models: CatalogModel[]
	installed?: Map<string, NamedPath>
	filters?: boolean
	activeId?: string | null
	activePath?: string | null
	selectsByPath?: boolean
	onSelect?: ModelsCatalogSectionProps['onSelect']
	onDownload?: ModelsCatalogSectionProps['onDownload']
	onDelete?: ModelsCatalogSectionProps['onDelete']
	onReveal?: ModelsCatalogSectionProps['onReveal']
}) {
	return render(
		<TooltipProvider>
			<ModelsCatalogSection
				title={m.modelsSpeechToText()}
				description={m.modelsSpeechToTextInfo()}
				models={models}
				installed={installed}
				filters={filters}
				activeId={activeId}
				activePath={activePath}
				selectsByPath={selectsByPath}
				onSelect={onSelect}
				onDownload={onDownload}
				onDelete={onDelete}
				onReveal={onReveal}
			/>
		</TooltipProvider>,
	)
}

describe('compact catalog rows', () => {
	it('renders one dense row with the name, note, size and quant', () => {
		renderCatalog({ models: [fixture()], selectsByPath: true })

		expect(screen.getByText('Fixture Model')).toBeTruthy()
		expect(screen.getByText('A fixture model')).toBeTruthy()
		expect(screen.getByText('Q8_0 · 731 MB')).toBeTruthy()
		expect(screen.getByText(m.catalogNotInstalled())).toBeTruthy()
		expect(screen.getByRole('button', { name: m.catalogQuantization() })).toBeTruthy()
		// Missing files offer a download, not Use/Delete.
		expect(screen.getByRole('button', { name: m.downloadModel() })).toBeTruthy()
		expect(screen.queryByRole('button', { name: m.catalogUse() })).toBeNull()
	})

	it('expands the quants under the row and switches the row size', async () => {
		const user = userEvent.setup()
		renderCatalog({ models: [fixture()], selectsByPath: true })

		await user.click(screen.getByRole('button', { name: m.catalogQuantization() }))
		const q4 = screen.getByRole('button', { name: /Q4_K_M · 485 MB/ })
		expect(q4).toBeTruthy()

		await user.click(q4)
		const toggle = screen.getByRole('button', { name: m.catalogQuantization() })
		expect(toggle.textContent).toContain('Q4_K_M · 485 MB')
		expect(toggle.textContent).not.toContain('Q8_0')
	})

	it('states a single quantization as a label, with no expander to open', () => {
		renderCatalog({
			models: [
				fixture({
					id: 'single',
					name: 'Single File Model',
					files: { Q8_0: { filename: 'single-Q8_0.gguf', size: 108_541_632, sha256: 'hash-single' } },
					quant: 'Q8_0',
				}),
			],
		})

		expect(screen.getByText('Q8_0 · 109 MB')).toBeTruthy()
		// One file is a fact, not a choice.
		expect(screen.queryByRole('button', { name: m.catalogQuantization() })).toBeNull()
	})

	it('states the requested file for a role that selects by id, and downloads it', async () => {
		const user = userEvent.setup()
		const onDownload = vi.fn()
		renderCatalog({
			models: [
				fixture({
					id: 'titanet',
					name: 'Embedding Model',
					role: 'embedding',
					files: {
						F16: { filename: 'titanet-F16.gguf', size: 44_486_752, sha256: 'hash-f16' },
						Q8_0: { filename: 'titanet-Q8_0.gguf', size: 23_965_792, sha256: 'hash-q8' },
					},
				}),
			],
			activeId: 'titanet',
			onDownload,
		})

		// The embedding role prefers F16, and that is the file its request names.
		expect(screen.getByText('F16 · 44 MB')).toBeTruthy()
		expect(screen.queryByRole('button', { name: m.catalogQuantization() })).toBeNull()

		await user.click(screen.getByRole('button', { name: m.downloadModel() }))
		expect(onDownload).toHaveBeenCalledWith(expect.objectContaining({ id: 'titanet' }), expect.objectContaining({ filename: 'titanet-F16.gguf' }))
	})

	it('keeps a stale non-preferred file deletable while the requested one is missing', async () => {
		const user = userEvent.setup()
		const stale = { name: 'titanet-Q8_0.gguf', path: '/models/titanet-Q8_0.gguf' }
		const onDelete = vi.fn()
		renderCatalog({
			models: [
				fixture({
					id: 'titanet',
					name: 'Embedding Model',
					role: 'embedding',
					files: {
						F16: { filename: 'titanet-F16.gguf', size: 44_486_752, sha256: 'hash-f16' },
						Q8_0: { filename: 'titanet-Q8_0.gguf', size: 23_965_792, sha256: 'hash-q8' },
					},
				}),
			],
			activeId: 'titanet',
			installed: new Map([[stale.name, stale]]),
			onDelete,
		})

		// The role requests F16, which is missing: download it, and still remove the stale Q8_0.
		expect(screen.getByText(m.catalogSelectedNotDownloaded())).toBeTruthy()
		expect(screen.getByRole('button', { name: m.downloadModel() })).toBeTruthy()
		await user.click(screen.getByRole('button', { name: m.catalogDeleteModel() }))
		await user.click(await screen.findByRole('button', { name: m.catalogConfirmDelete() }))
		expect(onDelete).toHaveBeenCalledWith([stale.path])
	})

	it('marks an installed entry and selects it with Use', async () => {
		const user = userEvent.setup()
		const entry = { name: 'fixture-Q8_0.gguf', path: '/models/fixture-Q8_0.gguf' }
		const onSelect = vi.fn()
		const onReveal = vi.fn()
		renderCatalog({
			models: [fixture()],
			installed: new Map([[entry.name, entry]]),
			onSelect,
			onReveal,
		})

		expect(screen.getByText(m.catalogInstalled())).toBeTruthy()
		await user.click(screen.getByRole('button', { name: m.catalogUse() }))
		expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'fixture-model' }), entry)

		await user.click(screen.getByRole('button', { name: m.showInFolder() }))
		expect(onReveal).toHaveBeenCalledWith(entry)
	})

	it('downloads the selected quant with its url, size and hash', async () => {
		const user = userEvent.setup()
		const onDownload = vi.fn()
		renderCatalog({ models: [fixture()], selectsByPath: true, onDownload })

		await user.click(screen.getByRole('button', { name: m.downloadModel() }))
		expect(onDownload).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'fixture-model' }),
			expect.objectContaining({ filename: 'fixture-Q8_0.gguf', size: 731_357_568, sha256: 'hash-q8' }),
		)

		await user.click(screen.getByRole('button', { name: m.catalogQuantization() }))
		await user.click(screen.getByRole('button', { name: /Q4_K_M · 485 MB/ }))
		await user.click(screen.getByRole('button', { name: m.downloadModel() }))
		expect(onDownload).toHaveBeenLastCalledWith(
			expect.objectContaining({ id: 'fixture-model' }),
			expect.objectContaining({ filename: 'fixture-Q4_K_M.gguf', size: 485_425_536, sha256: 'hash-q4' }),
		)
	})

	it('deletes an installed file after a confirm click, but never the active one', async () => {
		const user = userEvent.setup()
		const entry = { name: 'fixture-Q8_0.gguf', path: '/models/fixture-Q8_0.gguf' }
		const onDelete = vi.fn()
		renderCatalog({ models: [fixture()], installed: new Map([[entry.name, entry]]), activePath: entry.path, onDelete })

		const remove = screen.getByRole('button', { name: m.catalogActive() }) as HTMLButtonElement
		expect(remove.disabled).toBe(true)

		cleanup()
		renderCatalog({ models: [fixture()], installed: new Map([[entry.name, entry]]), onDelete })
		await user.click(screen.getByRole('button', { name: m.catalogDeleteModel() }))
		await user.click(await screen.findByRole('button', { name: m.catalogConfirmDelete() }))
		expect(onDelete).toHaveBeenCalledWith(['/models/fixture-Q8_0.gguf'])
	})
})

describe('entry details under the row', () => {
	it('expands the languages, streaming and translation availability under the row', async () => {
		const user = userEvent.setup()
		renderCatalog({ models: [fixture()] })

		await user.click(screen.getByRole('button', { name: m.catalogDetails() }))

		expect(screen.getByText(`${m.catalogLanguages()}: en`)).toBeTruthy()
		// The fixture streams and translates: the positive facts, not limitation notes.
		expect(screen.getByText(m.catalogStreaming())).toBeTruthy()
		expect(screen.getByText(m.catalogTranslation())).toBeTruthy()
		expect(screen.queryByText(m.modelLimitationStreaming())).toBeNull()
		expect(screen.queryByText(m.modelLimitationTranslation())).toBeNull()
		// Single language without detection: the language limitation is named too.
		expect(screen.getByText(m.modelLimitationLanguage({ language: 'en' }))).toBeTruthy()
	})

	it('states the missing streaming and translation as limitations', async () => {
		const user = userEvent.setup()
		renderCatalog({
			models: [
				fixture({
					id: 'plain',
					name: 'Plain Model',
					capabilities: { streaming: false, translate: false, languageDetection: false, timestamps: true },
				}),
			],
		})

		await user.click(screen.getByRole('button', { name: m.catalogDetails() }))

		expect(screen.getByText(m.modelLimitationStreaming())).toBeTruthy()
		expect(screen.getByText(m.modelLimitationTranslation())).toBeTruthy()
		expect(screen.queryByText(m.catalogStreaming())).toBeNull()
		expect(screen.queryByText(m.catalogTranslation())).toBeNull()
	})

	it('shows no limitation notes for a fully capable entry', async () => {
		const user = userEvent.setup()
		renderCatalog({
			models: [
				fixture({
					id: 'capable',
					name: 'Capable Model',
					languages: ['en', 'de', 'es', 'fr', 'it', 'pt', 'ru'],
					capabilities: { streaming: true, translate: true, languageDetection: true, timestamps: true },
				}),
			],
		})

		await user.click(screen.getByRole('button', { name: m.catalogDetails() }))

		expect(screen.getByText(m.catalogStreaming())).toBeTruthy()
		expect(screen.getByText(m.catalogTranslation())).toBeTruthy()
		expect(screen.queryByText(m.modelLimitationStreaming())).toBeNull()
		expect(screen.queryByText(m.modelLimitationTranslation())).toBeNull()
		expect(screen.queryByText(m.modelLimitationLanguage({ language: 'en' }))).toBeNull()
	})

	it('caps a long language list like the models docs do', async () => {
		const user = userEvent.setup()
		renderCatalog({
			models: [
				fixture({
					id: 'polyglot',
					name: 'Polyglot Model',
					languages: ['en-US', 'en-GB', 'de', 'es', 'fr', 'it', 'pt', 'ru'],
					capabilities: { streaming: true, translate: true, languageDetection: true, timestamps: true },
				}),
			],
		})

		await user.click(screen.getByRole('button', { name: m.catalogDetails() }))

		// Base codes, deduplicated, capped at five with a count of the rest.
		expect(screen.getByText(`${m.catalogLanguages()}: en, de, es, fr, it +2`)).toBeTruthy()
	})
})

describe('the selected file is missing', () => {
	it('marks a selected model whose file is missing without reading as active', () => {
		renderCatalog({ models: [fixture()], activeId: 'fixture-model' })

		// "Active" beside "Not downloaded" reads as a contradiction: the badge waits for the file.
		expect(screen.getByText(m.catalogSelectedNotDownloaded())).toBeTruthy()
		expect(screen.queryByText(m.catalogActive())).toBeNull()
		expect(screen.getByRole('button', { name: m.downloadModel() })).toBeTruthy()
		expect(screen.queryByRole('button', { name: m.catalogUse() })).toBeNull()
	})

	it('marks the selection active once its file is installed', () => {
		const entry = { name: 'fixture-Q8_0.gguf', path: '/models/fixture-Q8_0.gguf' }
		renderCatalog({ models: [fixture()], installed: new Map([[entry.name, entry]]), activeId: 'fixture-model' })

		expect(screen.getByText(m.catalogActive())).toBeTruthy()
		expect(screen.queryByText(m.catalogSelectedNotDownloaded())).toBeNull()
	})
})

describe('catalog filters', () => {
	it('searches by name and shows the no-matches note when nothing survives', async () => {
		const user = userEvent.setup()
		renderCatalog({ models: [fixture(), fixture({ id: 'other', name: 'Other Model' })], filters: true })

		await user.type(screen.getByPlaceholderText(m.catalogSearch()), 'Other')
		expect(screen.getByText('Other Model')).toBeTruthy()
		expect(screen.queryByText('Fixture Model')).toBeNull()

		await user.type(screen.getByPlaceholderText(m.catalogSearch()), 'zzz')
		expect(screen.getByText(m.catalogNoMatches())).toBeTruthy()
	})

	it('keeps only streaming entries when the streaming chip is on', async () => {
		const user = userEvent.setup()
		renderCatalog({
			models: [
				fixture({ name: 'Streaming Model' }),
				fixture({ id: 'plain', name: 'Plain Model', capabilities: { streaming: false, translate: false, languageDetection: false, timestamps: true } }),
			],
			filters: true,
		})

		await user.click(screen.getByRole('button', { name: m.catalogStreaming() }))
		expect(screen.getByText('Streaming Model')).toBeTruthy()
		expect(screen.queryByText('Plain Model')).toBeNull()
	})
})

describe('the speech-to-text section', () => {
	function makeVm(models: NamedPath[] = [], modelPath: string | null = null) {
		return {
			downloadURL: '',
			setDownloadURL: vi.fn(),
			downloadModel: vi.fn(),
			openModelsUrl: vi.fn(),
			openModelPath: vi.fn(),
			changeModelsFolder: vi.fn(),
			selectModel: mocks.selectModel,
			openSelectedModel: mocks.openSelectedModel,
			loadModels: mocks.loadModels,
			models,
			preference: { modelPath },
		} as unknown as SettingsViewModel
	}

	it('lists only speech-to-text entries, not the other roles', () => {
		render(
			<TooltipProvider>
				<ModelsAsrSection vm={makeVm()} />
			</TooltipProvider>,
		)

		expect(screen.getByText('Parakeet Unified English 0.6B')).toBeTruthy()
		expect(screen.queryByText('NVIDIA Nemotron-3-Diarization Q8_0')).toBeNull()
		expect(screen.queryByText('NVIDIA TitaNet-Large (speaker embedding)')).toBeNull()
	})

	it('selects an installed speech-to-text model from its row', async () => {
		const user = userEvent.setup()
		const entry = { name: 'parakeet-unified-en-0.6b-Q8_0.gguf', path: '/models/parakeet-unified-en-0.6b-Q8_0.gguf' }
		render(
			<TooltipProvider>
				<ModelsAsrSection vm={makeVm([entry])} />
			</TooltipProvider>,
		)

		expect(await screen.findByText(m.catalogInstalled())).toBeTruthy()
		await user.click(screen.getByRole('button', { name: m.catalogUse() }))
		expect(mocks.selectModel).toHaveBeenCalledWith(entry.path)
	})

	it('downloads a speech-to-text entry and refreshes the installed list', async () => {
		const user = userEvent.setup()
		mocks.downloadModel.mockResolvedValue('/models/parakeet-unified-en-0.6b-Q8_0.gguf')
		render(
			<TooltipProvider>
				<ModelsAsrSection vm={makeVm()} />
			</TooltipProvider>,
		)

		// The catalog's own one-click download comes before the paste-a-URL row.
		await user.click(screen.getAllByRole('button', { name: m.downloadModel() })[0]!)
		expect(mocks.downloadModel).toHaveBeenCalledWith(expect.objectContaining({ size: expect.any(Number), sha256: expect.any(String) }))
		expect(mocks.loadModels).toHaveBeenCalled()
	})
})

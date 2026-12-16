import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { join } from '@tauri-apps/api/path'
import { Check, ChevronDown, Download, ExternalLink, FolderOpen, Link as LinkIcon, Loader2, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { m } from '~/paraglide/messages.js'
import { asrCatalog, availability, baseLanguage, catalogFileOf, defaultQuant, fileUrl, providerOf, sizeMb, type CatalogFileEntry, type CatalogModel } from '~/lib/catalog'
import { downloadSnapshot, subscribeDownloads } from '~/lib/downloads'
import { deleteModelFile, downloadModel, getModelDisplayName, isModelFileUsable } from '~/lib/model'
import { cn } from '~/lib/style'
import { errorMessage } from '~/lib/errors'
import { Badge } from '~/components/ui/badge'
import { Input } from '~/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { ActionRow, IconAction, SettingsGroup, SettingsRow, rowControlClass, type SettingsViewModel } from './shared'
import type { NamedPath } from '~/lib/types'
import { ReactComponent as FolderIcon } from '~/icons/folder.svg'
import { ReactComponent as WrenchIcon } from '~/icons/wrench.svg'

/** Provider filter value for manual downloads that no catalog provider claims. */
const CUSTOM_PROVIDER = 'custom'

/** The model's page on Hugging Face, at the exact revision the catalog pins. */
function repoUrl(model: CatalogModel): string {
	return `https://huggingface.co/${model.repository}/tree/${model.revision}`
}

/** A trash button that asks for a second click before deleting — one icon, no dialog. */
function DeleteAction({
	label,
	onConfirm,
	disabled,
	disabledReason,
}: {
	label: string
	onConfirm: () => void
	disabled?: boolean
	/** Why the action is unavailable, shown on the icon instead of the plain label. */
	disabledReason?: string
}) {
	const [confirming, setConfirming] = useState(false)
	useEffect(() => {
		if (!confirming) return
		const timer = setTimeout(() => setConfirming(false), 3000)
		return () => clearTimeout(timer)
	}, [confirming])

	return confirming ? (
		<IconAction
			label={m.catalogConfirmDelete()}
			icon={<Check className="h-4 w-4 text-red-500" />}
			onClick={() => {
				setConfirming(false)
				onConfirm()
			}}
		/>
	) : (
		<IconAction
			variant="outline"
			label={disabled ? (disabledReason ?? label) : label}
			title={disabled ? disabledReason : undefined}
			icon={<Trash2 className="h-4 w-4" />}
			disabled={disabled}
			onClick={() => setConfirming(true)}
		/>
	)
}

/** A streaming/translation filter chip. */
function FilterChip({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
	return (
		<button
			type="button"
			aria-pressed={active}
			onClick={onClick}
			className={cn(
				'rounded-full border px-2.5 py-1 text-xs transition-colors',
				active ? 'border-primary bg-primary/10 text-foreground' : 'border-input text-muted-foreground hover:text-foreground',
			)}>
			{label}
		</button>
	)
}

export interface CatalogFilesState {
	/** Every usable file on disk, by catalog file name. */
	installed: Map<string, NamedPath>
	folder: string | null
	/** False until the first filesystem check resolves. */
	checked: boolean
	refresh: () => Promise<void>
}

/**
 * Fired in this window when a support model's file changes hands between roles — the default VAD
 * is the diarization model's own file, so a download or a delete in one section changes what the
 * others see installed. The name predates the VAD role and is kept so existing listeners and the
 * window event tests keep working.
 */
export const SUPPORT_MODEL_CHANGED_EVENT = 'vibe:diarize-model-changed'

/** Tell every section that mirrors a support model's files to revalidate. */
export function announceSupportModelChanged() {
	window.dispatchEvent(new Event(SUPPORT_MODEL_CHANGED_EVENT))
}

/**
 * Check the files of a small catalog role (diarization, embeddings) once and
 * again on window focus or when the last download lands. ASR keeps using the
 * installed-model list the settings view already loads, so this only runs for
 * the roles whose files are auxiliary.
 */
export function useCatalogFiles(models: CatalogModel[]): CatalogFilesState {
	const [state, setState] = useState<Omit<CatalogFilesState, 'refresh'>>({
		installed: new Map(),
		folder: null,
		checked: false,
	})
	const modelsRef = useRef(models)
	modelsRef.current = models
	// A string keeps the effect stable even when a caller builds the array inline.
	const fileKey = models.map((model) => `${model.id}:${Object.keys(model.files).join(',')}`).join('|')

	const refresh = useCallback(async () => {
		try {
			const folder = await invoke<string>('get_models_folder')
			const installed = new Map<string, NamedPath>()
			for (const model of modelsRef.current) {
				for (const file of Object.values(model.files)) {
					const path = await join(folder, file.filename)
					if (await isModelFileUsable(path).catch(() => false)) installed.set(file.filename, { name: file.filename, path })
				}
			}
			setState({ installed, folder, checked: true })
		} catch (error) {
			console.error('failed to check the catalog models:', error)
			setState({ installed: new Map(), folder: null, checked: true })
		}
	}, [])

	useEffect(() => {
		void refresh()
		const onFocus = () => void refresh()
		window.addEventListener('focus', onFocus)
		// A support role shares files with its peers — the default VAD is the diarization
		// model's own file — so a delete or a download in one section has to re-check the
		// others, or they keep showing a file that is gone (or missing one that landed).
		const onChanged = () => void refresh()
		window.addEventListener(SUPPORT_MODEL_CHANGED_EVENT, onChanged)
		const unsubscribe = subscribeDownloads(() => {
			// Only the last in-flight download finishing can mean a file has landed.
			if (downloadSnapshot().count === 0) void refresh()
		})
		return () => {
			window.removeEventListener('focus', onFocus)
			window.removeEventListener(SUPPORT_MODEL_CHANGED_EVENT, onChanged)
			unsubscribe()
		}
	}, [refresh, fileKey])

	return { ...state, refresh }
}

/** One catalog model: a dense row with its quants expanding underneath. */
function CompactModelRow({
	model,
	installed,
	active,
	activePath,
	checked,
	selectsByPath,
	onSelect,
	onDownload,
	onDelete,
	onReveal,
	isPathProtected,
}: {
	model: CatalogModel
	installed: Map<string, NamedPath>
	active: boolean
	activePath: string | null
	checked: boolean
	/** A path-selected role can use any installed quantization; an id-selected one always requests the preferred file. */
	selectsByPath: boolean
	onSelect: (model: CatalogModel, entry: NamedPath) => void
	onDownload: (model: CatalogModel, file: CatalogFileEntry) => void
	onDelete: (paths: string[]) => void
	onReveal: (entry: NamedPath) => void
	isPathProtected?: (path: string) => boolean
}) {
	const [quant, setQuant] = useState(defaultQuant(model))
	const [expanded, setExpanded] = useState(false)
	const [detailsOpen, setDetailsOpen] = useState(false)
	const quants = Object.entries(model.files)
	// An id-selected role's request always names the entry's preferred file, so the row mirrors
	// that file here too: otherwise "Selected · not downloaded" could have no download behind it
	// while another quantization sits installed.
	const requested = catalogFileOf(model)
	const file = selectsByPath ? (model.files[quant] ?? requested) : requested
	const shownQuant = selectsByPath ? quant : defaultQuant(model)
	const choosable = selectsByPath && quants.length > 1
	const entry = file ? installed.get(file.filename) : undefined
	// A path selection already matched an installed file; an id selection names the requested file.
	const activeInstalled = selectsByPath ? active : entry !== undefined
	const status = availability(model, shownQuant)
	const installedPaths = Object.values(model.files)
		.map((candidate) => installed.get(candidate.filename)?.path)
		.filter((path): path is string => path !== undefined)
	const deletablePaths = installedPaths.filter((path) => path !== activePath && !(isPathProtected?.(path) ?? false))
	const onlyActive = installedPaths.length > 0 && installedPaths.every((path) => path === activePath)
	let deleteDisabledReason: string | undefined
	if (deletablePaths.length === 0) {
		deleteDisabledReason = onlyActive ? m.catalogActive() : m.catalogInUseByRole()
	}
	const note = model.description || (model.role === 'diarize' ? m.catalogDiarizeNote() : '')
	const fileLabel = `${shownQuant}${file ? ` · ${sizeMb(file.size)} MB` : ''}`
	// The entry's honest metadata: base language codes, capped like the docs page caps them.
	const languageCodes = [...new Set(model.languages.map(baseLanguage))]
	const languagesLabel = languageCodes.length <= 5 ? languageCodes.join(', ') : `${languageCodes.slice(0, 5).join(', ')} +${languageCodes.length - 5}`
	// A limitation is only named when it is one: single-language models without detection cannot
	// pick the language themselves; missing streaming and translation show as their own notes.
	const languageLimitation = languageCodes.length === 1 && !model.capabilities.languageDetection ? languageCodes[0] : null

	return (
		<div className={cn('px-4 py-2.5', active && 'bg-primary/5')}>
			<div className="flex items-center gap-3">
				<div className="min-w-0 flex-1">
					<div className="flex min-w-0 items-center gap-2">
						<span className="truncate text-sm font-medium text-foreground">{model.name}</span>
						{/* "Active" claims the model can run, so it waits for the file; a selection that
						names a missing file says so instead of reading as a contradiction. */}
						{active && activeInstalled && <Badge>{m.catalogActive()}</Badge>}
						{active && !activeInstalled && checked && <Badge variant="outline">{m.catalogSelectedNotDownloaded()}</Badge>}
						{!active && installedPaths.length > 0 && <Badge variant="outline">{m.catalogInstalled()}</Badge>}
						{checked && !active && installedPaths.length === 0 && <span className="text-xs text-muted-foreground">{m.catalogNotInstalled()}</span>}
						<a
							href={repoUrl(model)}
							target="_blank"
							rel="noreferrer"
							aria-label={m.catalogOpenOnHuggingFace()}
							className="shrink-0 text-muted-foreground hover:text-foreground">
							<ExternalLink className="h-3.5 w-3.5" />
						</a>
					</div>
					<div className="flex items-center gap-2">
						{note && <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{note}</p>}
						<button
							type="button"
							aria-expanded={detailsOpen}
							onClick={() => setDetailsOpen((value) => !value)}
							className="flex shrink-0 cursor-pointer items-center gap-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground">
							{m.catalogDetails()}
							<ChevronDown className={cn('h-3 w-3 transition-transform', detailsOpen && 'rotate-180')} />
						</button>
					</div>
				</div>

				{choosable ? (
					<button
						type="button"
						aria-label={m.catalogQuantization()}
						aria-expanded={expanded}
						onClick={() => setExpanded((value) => !value)}
						className={cn(
							'flex shrink-0 items-center gap-1 rounded-lg border border-input px-2 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground',
							expanded && 'text-foreground',
						)}>
						<span>
							{fileLabel}
						</span>
						<ChevronDown className={cn('h-3.5 w-3.5 transition-transform', expanded && 'rotate-180')} />
					</button>
				) : (
					/* One file is a fact, not a choice: an expander that opens the same single option
					is noise, so the entry states its quantization and size as plain text. */
					<span className="shrink-0 rounded-lg px-2 py-1 text-xs text-muted-foreground">{fileLabel}</span>
				)}

				<div className="flex shrink-0 items-center gap-1.5">
					{!checked ? (
						<Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
					) : (
						<>
							{entry ? (
								<>
									{!active && <IconAction label={m.catalogUse()} icon={<Check className="h-4 w-4" />} onClick={() => onSelect(model, entry)} />}
									<IconAction variant="outline" label={m.showInFolder()} icon={<FolderOpen className="h-4 w-4" />} onClick={() => onReveal(entry)} />
								</>
							) : (
								<IconAction
									label={m.downloadModel()}
									icon={<Download className="h-4 w-4" />}
									disabled={!status.ok || !file}
									onClick={() => file && onDownload(model, file)}
								/>
							)}
							{/* A quantization left from an older pick is still a file on disk: keep a delete
							action even when the requested file is the one that is missing. */}
							{installedPaths.length > 0 && (
								<DeleteAction
									label={m.catalogDeleteModel()}
									disabled={deletablePaths.length === 0}
									disabledReason={deleteDisabledReason}
									onConfirm={() => onDelete(deletablePaths)}
								/>
							)}
						</>
					)}
				</div>
			</div>

			{expanded && choosable && (
				<div className="mt-2 flex flex-wrap gap-1.5">
					{quants.map(([candidate, candidateFile]) => {
						const isInstalled = installed.has(candidateFile.filename)
						const isSelected = candidate === quant
						return (
							<button
								key={candidate}
								type="button"
								aria-pressed={isSelected}
								onClick={() => setQuant(candidate)}
								className={cn(
									'flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs transition-colors',
									isSelected ? 'border-primary bg-primary/10 text-foreground' : 'border-input text-muted-foreground hover:text-foreground',
								)}>
								{isInstalled && <Check className="h-3 w-3 text-primary" aria-label={m.catalogInstalled()} />}
								{candidate} · {sizeMb(candidateFile.size)} MB
							</button>
						)
					})}
				</div>
			)}

			{detailsOpen && (
				<div className="mt-2 space-y-1.5 pb-1 text-xs text-muted-foreground">
					<p>
						{m.catalogLanguages()}: {languagesLabel}
					</p>
					<div className="flex flex-wrap items-center gap-x-4 gap-y-1">
						<span className="flex items-center gap-1">
							{model.capabilities.streaming ? (
								<>
									<Check className="h-3 w-3 text-primary" aria-hidden="true" />
									{m.catalogStreaming()}
								</>
							) : (
								m.modelLimitationStreaming()
							)}
						</span>
						<span className="flex items-center gap-1">
							{model.capabilities.translate ? (
								<>
									<Check className="h-3 w-3 text-primary" aria-hidden="true" />
									{m.catalogTranslation()}
								</>
							) : (
								m.modelLimitationTranslation()
							)}
						</span>
					</div>
					{languageLimitation && <p>{m.modelLimitationLanguage({ language: languageLimitation })}</p>}
				</div>
			)}

			{!status.ok && (
				<p className="mt-1 text-xs text-amber-600 dark:text-amber-400">
					{status.reason === 'engine' ? m.catalogRequiresEngine({ requirement: status.requirement }) : m.catalogRequiresGguf()}
				</p>
			)}
		</div>
	)
}

/** An installed ASR file the catalog does not know (manual download). */
function ExtraModelRow({
	entry,
	active,
	displayName,
	onSelect,
	onDelete,
	onReveal,
}: {
	entry: NamedPath
	active: boolean
	displayName: string
	onSelect: (entry: NamedPath) => void
	onDelete: (paths: string[]) => void
	onReveal: (entry: NamedPath) => void
}) {
	return (
		<div className={cn('flex items-center gap-3 px-4 py-2.5', active && 'bg-primary/5')}>
			<div className="min-w-0 flex-1">
				<div className="flex items-center gap-2">
					<span className="truncate text-sm font-medium text-foreground">{displayName}</span>
					{active ? <Badge>{m.catalogActive()}</Badge> : <Badge variant="outline">{m.catalogInstalled()}</Badge>}
				</div>
				<p className="truncate text-xs text-muted-foreground">{m.catalogUncatalogued()}</p>
			</div>
			<div className="flex shrink-0 items-center gap-1.5">
				{!active && <IconAction label={m.catalogUse()} icon={<Check className="h-4 w-4" />} onClick={() => onSelect(entry)} />}
				<IconAction variant="outline" label={m.showInFolder()} icon={<FolderOpen className="h-4 w-4" />} onClick={() => onReveal(entry)} />
				<DeleteAction label={m.catalogDeleteModel()} disabled={active} disabledReason={m.catalogActive()} onConfirm={() => onDelete([entry.path])} />
			</div>
		</div>
	)
}

export interface ModelsCatalogSectionProps {
	title: string
	description: string
	/** Entries of exactly one role; the caller filters with the role helpers. */
	models: CatalogModel[]
	installed: Map<string, NamedPath>
	/** Selection by catalog id (diarization, embeddings). */
	activeId?: string | null
	/** Selection by installed path (speech to text). */
	activePath?: string | null
	/** A path-selected role can use any installed quantization; an id-selected one always uses the preferred file. */
	selectsByPath?: boolean
	checked?: boolean
	extras?: NamedPath[]
	/** Show the search, capability, language and provider filters. */
	filters?: boolean
	/** Rows rendered after the catalog, inside the same group. */
	footer?: ReactNode
	onSelect: (model: CatalogModel, entry: NamedPath) => void
	/** Select an installed file that no catalog entry claims. */
	onSelectExtra?: (entry: NamedPath) => void
	onDownload: (model: CatalogModel, file: CatalogFileEntry) => void
	onDelete: (paths: string[]) => void
	onReveal: (entry: NamedPath) => void
	/**
	 * A file another role still resolves to, which this section must not delete. The default VAD
	 * is the diarization model's own file, so deleting it here would take diarization with it.
	 */
	isPathProtected?: (path: string) => boolean
}

/**
 * One role's catalog as compact rows: a section header, the entries of that
 * role, and the actions that apply to each entry's state. Roles never share a
 * list — the caller passes only the entries `asrCatalog`, `diarizeCatalog` or
 * `embeddingCatalog` returned.
 */
export function ModelsCatalogSection({
	title,
	description,
	models,
	installed,
	activeId,
	activePath,
	selectsByPath = false,
	checked = true,
	extras = [],
	filters = false,
	footer,
	onSelect,
	onSelectExtra,
	onDownload,
	onDelete,
	onReveal,
	isPathProtected,
}: ModelsCatalogSectionProps) {
	const [query, setQuery] = useState('')
	const [streaming, setStreaming] = useState(false)
	const [translation, setTranslation] = useState(false)
	const [language, setLanguage] = useState('all')
	const [provider, setProvider] = useState('all')

	const languages = useMemo(() => [...new Set(models.flatMap((model) => model.languages.map(baseLanguage)))].sort(), [models])
	const providers = useMemo(() => [...new Set(models.map((model) => providerOf(model)))].sort(), [models])

	const visible = useMemo(() => {
		const filtered = models.filter((model) => {
			if (streaming && !model.capabilities.streaming) return false
			if (translation && !model.capabilities.translate) return false
			if (language !== 'all' && !model.languages.some((tag) => baseLanguage(tag) === language)) return false
			if (provider !== 'all' && providerOf(model) !== provider) return false
			if (query && !model.name.toLowerCase().includes(query.trim().toLowerCase())) return false
			return true
		})
		// The active entry leads, then installed ones; the sort is stable inside each run.
		return filtered.sort((a, b) => {
			const activeDelta = Number(b.id === activeId) - Number(a.id === activeId)
			if (activeDelta !== 0) return activeDelta
			const isInstalled = (model: CatalogModel) => Object.values(model.files).some((file) => installed.has(file.filename))
			return Number(isInstalled(b)) - Number(isInstalled(a))
		})
	}, [models, query, streaming, translation, language, provider, activeId, installed])

	return (
		<SettingsGroup title={title} description={description} tone="plain">
			{filters && (
				<div className="flex flex-wrap items-center gap-2 px-4 py-3">
					<Input
						type="search"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder={m.catalogSearch()}
						className={`w-56 ${rowControlClass}`}
					/>
					<FilterChip label={m.catalogStreaming()} active={streaming} onClick={() => setStreaming((value) => !value)} />
					<FilterChip label={m.catalogTranslation()} active={translation} onClick={() => setTranslation((value) => !value)} />
					<Select value={language} onValueChange={setLanguage}>
						<SelectTrigger aria-label={m.language()} className={`w-40 ${rowControlClass}`}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="all">{m.catalogAllLanguages()}</SelectItem>
							{languages.map((code) => (
								<SelectItem key={code} value={code}>
									{code}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<Select value={provider} onValueChange={setProvider}>
						<SelectTrigger aria-label={m.catalogProvider()} className={`w-40 ${rowControlClass}`}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="all">{m.catalogAllProviders()}</SelectItem>
							<SelectItem value={CUSTOM_PROVIDER}>{m.catalogCustom()}</SelectItem>
							{providers.map((name) => (
								<SelectItem key={name} value={name}>
									{name}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
			)}

			{extras.map((entry) => (
				<ExtraModelRow
					key={entry.path}
					entry={entry}
					active={entry.path === activePath}
					displayName={getModelDisplayName(entry.name)}
					onSelect={onSelectExtra ?? (() => {})}
					onDelete={onDelete}
					onReveal={onReveal}
				/>
			))}

			{visible.map((model) => {
				const active =
					activeId === model.id ||
					(activePath != null && Object.values(model.files).some((file) => installed.get(file.filename)?.path === activePath))
				return (
					<CompactModelRow
						key={model.id}
						model={model}
						installed={installed}
						active={active}
						activePath={activePath ?? null}
						checked={checked}
						selectsByPath={selectsByPath}
						onSelect={onSelect}
						onDownload={onDownload}
						onDelete={onDelete}
						onReveal={onReveal}
						isPathProtected={isPathProtected}
					/>
				)
			})}

			{visible.length === 0 && extras.length === 0 && <p className="px-4 py-3 text-sm text-muted-foreground">{m.catalogNoMatches()}</p>}

			{footer}
		</SettingsGroup>
	)
}

/**
 * Speech to text: the ASR catalog with its filters, the paste-a-URL download and
 * the models folder rows. Installed files the catalog does not know stay in the
 * same section, above the catalog.
 */
export function ModelsAsrSection({ vm }: { vm: SettingsViewModel }) {
	const models = useMemo(() => asrCatalog(), [])
	const installed = useMemo(() => new Map(vm.models.map((entry) => [entry.name, entry])), [vm.models])
	const extra = useMemo(
		() => vm.models.filter((entry) => !models.some((model) => Object.values(model.files).some((file) => file.filename === entry.name))),
		[vm.models, models],
	)

	async function startDownload(model: CatalogModel, file: CatalogFileEntry) {
		try {
			const path = await downloadModel({ url: fileUrl(model, file), size: file.size, sha256: file.sha256 })
			if (path) {
				toast.success(m.downloadComplete())
				// Rescan so the row flips to installed without waiting for a window refocus.
				await vm.loadModels()
			}
		} catch (error) {
			console.error('failed to download the catalog model:', error)
			toast.error(errorMessage(error))
		}
	}

	async function removeFiles(paths: string[]) {
		const deletable = paths.filter((path) => path !== vm.preference.modelPath)
		if (deletable.length === 0) return
		try {
			await Promise.all(deletable.map((path) => deleteModelFile(path)))
			toast.success(m.catalogDeleted())
			await vm.loadModels()
		} catch (error) {
			console.error('failed to delete the model file:', error)
			toast.error(errorMessage(error))
		}
	}

	return (
		<ModelsCatalogSection
			title={m.modelsSpeechToText()}
			description={m.modelsSpeechToTextInfo()}
			models={models}
			installed={installed}
			activePath={vm.preference.modelPath}
			selectsByPath
			extras={extra}
			filters
			onSelect={(_, entry) => void vm.selectModel(entry.path)}
			onSelectExtra={(entry) => void vm.selectModel(entry.path)}
			onDownload={(model, file) => void startDownload(model, file)}
			onDelete={(paths) => void removeFiles(paths)}
			onReveal={(entry) => vm.openSelectedModel(entry.path)}
			footer={
				<>
					<SettingsRow label={m.downloadModel()} hint={m.infoDownloadModel()} description={m.downloadModelExplanation()}>
						<Input
							type="text"
							value={vm.downloadURL}
							onChange={(event) => vm.setDownloadURL(event.target.value)}
							placeholder={m.pasteModelLink()}
							onKeyDown={(event) => (event.key === 'Enter' ? vm.downloadModel() : null)}
							className={`w-56 ${rowControlClass}`}
						/>
						<IconAction label={m.downloadModel()} icon={<Download className="h-4 w-4" />} onClick={vm.downloadModel} disabled={!vm.downloadURL} />
					</SettingsRow>
					<ActionRow label={m.downloadModelsLink()} icon={<LinkIcon className="h-4 w-4" />} onClick={vm.openModelsUrl} />
					<ActionRow label={m.modelsFolder()} icon={<FolderIcon className="h-4 w-4" />} onClick={vm.openModelPath} />
					<ActionRow label={m.changeModelsFolder()} icon={<WrenchIcon className="h-4 w-4" />} onClick={vm.changeModelsFolder} />
				</>
			}
		/>
	)
}

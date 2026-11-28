import { useVirtualizer } from '@tanstack/react-virtual'
import { invoke } from '@tauri-apps/api/core'
import * as dialog from '@tauri-apps/plugin-dialog'
import * as fs from '@tauri-apps/plugin-fs'
import { Download, MoreHorizontal, Plus, Search, Settings, Smartphone, X } from 'lucide-react'
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { m } from '~/paraglide/messages.js'
import { modelDisplayName } from '~/lib/model'
import { usePreferenceProvider } from '~/providers/preference'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '~/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { cn } from '~/lib/style'
import {
	deleteMeeting,
	deleteMeetingVariant,
	listMeetings,
	meetingMediaPath,
	readMeetingVariant,
	renameMeeting,
	resolveMeetingVariantAudio,
	variantRecordPath,
	variantsWithAvailability,
	type MeetingEntry,
	type MeetingTarget,
} from '~/lib/meeting-store'
import { groupMeetingsByDay } from '~/lib/meeting-model'
import { deleteWithPlaybackHoldsReleased, notifyTranscriptsChanged, TRANSCRIPTS_CHANGED_EVENT, TRANSCRIPT_VERSION } from '~/lib/transcripts-store'

import { openSettingsSection } from '~/lib/app'
import { TOGGLE_SIDEBAR_EVENT } from '~/components/layout'
import { getTextDirection } from '~/paraglide/runtime.js'
import { UpdaterContext } from '~/providers/updater'
import { Spinner } from '~/components/ui/spinner'
import { useSession } from '../session'
import RetranscribeDialog from './retranscribe-dialog'
import type { Job } from '../hooks/use-transcribe-queue'

/** Resize bounds: never narrower than the rows need, never much wider than the default. */
const DEFAULT_WIDTH = 288
const MIN_WIDTH = 248
const MAX_WIDTH = 380
/**
 * Closing is a separate gesture from resizing: the panel stops following the pointer at MIN_WIDTH,
 * and only collapses once the pointer is dragged this close to the window edge — far enough past
 * the minimum that it can't happen by accident.
 */
const CLOSE_EDGE = 56
/** A recent row is two lines of text plus its padding; the virtualizer measures the real height after mount. */
const ROW_HEIGHT = 52
/** A day heading is one short, uppercase line above its meetings. */
const DAY_HEADER_HEIGHT = 30
const WIDTH_STORAGE_KEY = 'vibe_sidebar_width'

function clampWidth(width: number) {
	return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width))
}

/** Pointer-drag resize on the sidebar's trailing edge; the width survives a reload. */
function useResizableWidth() {
	const [width, setWidth] = useState(() => {
		try {
			const stored = Number(window.localStorage.getItem(WIDTH_STORAGE_KEY))
			return Number.isFinite(stored) && stored > 0 ? clampWidth(stored) : DEFAULT_WIDTH
		} catch {
			return DEFAULT_WIDTH
		}
	})
	const [dragging, setDragging] = useState(false)
	const start = useRef({ x: 0, width: DEFAULT_WIDTH })
	// Tracks the un-clamped width so we can tell "dragged well past the minimum" from "at the minimum".
	const raw = useRef(width)
	// The collapse fires mid-drag; this keeps a stray move event from toggling it straight back open.
	const collapsed = useRef(false)

	function persist(value: number) {
		try {
			window.localStorage.setItem(WIDTH_STORAGE_KEY, String(value))
		} catch {
			/* private mode — the width still holds for this session */
		}
	}

	function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
		if (event.button !== 0) return
		event.preventDefault()
		event.currentTarget.setPointerCapture(event.pointerId)
		start.current = { x: event.clientX, width }
		raw.current = width
		collapsed.current = false
		setDragging(true)
	}

	function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
		if (!dragging || collapsed.current) return
		// The panel is always docked to the window's left edge, so dragging right always widens it.
		raw.current = start.current.width + (event.clientX - start.current.x)
		// The panel stops moving at MIN_WIDTH; only a pointer dragged to the very window edge closes it.
		if (event.clientX < CLOSE_EDGE) {
			collapsed.current = true
			setDragging(false)
			if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
			// The width we reopen at stays untouched.
			window.dispatchEvent(new CustomEvent(TOGGLE_SIDEBAR_EVENT))
			return
		}
		setWidth(clampWidth(raw.current))
	}

	function endDrag(event: React.PointerEvent<HTMLDivElement>) {
		if (!dragging) return
		if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
		setDragging(false)
		persist(clampWidth(raw.current))
	}

	function onDoubleClick() {
		setWidth(DEFAULT_WIDTH)
		raw.current = DEFAULT_WIDTH
		persist(DEFAULT_WIDTH)
	}

	// While dragging, the whole window should show the resize cursor and stop selecting text.
	useEffect(() => {
		if (!dragging) return
		const previousCursor = document.body.style.cursor
		const previousSelect = document.body.style.userSelect
		document.body.style.cursor = 'col-resize'
		document.body.style.userSelect = 'none'
		return () => {
			document.body.style.cursor = previousCursor
			document.body.style.userSelect = previousSelect
		}
	}, [dragging])

	return { width, dragging, handleProps: { onPointerDown, onPointerMove, onPointerUp: endDrag, onPointerCancel: endDrag, onDoubleClick } }
}

/** "just now" / "14m ago" / "3h ago" / "2d ago" / "Aug 19" / "Aug 19, 2024" */
function relativeDate(date: Date) {
	const time = date.getTime()
	if (!time) return ''
	const minutes = Math.floor((Date.now() - time) / 60_000)
	if (minutes < 1) return m.justNow()
	if (minutes < 60) return m.minutesAgo({ minutes: String(minutes) })
	const hours = Math.floor(minutes / 60)
	if (hours < 24) return m.hoursAgo({ hours: String(hours) })
	const days = Math.floor(hours / 24)
	if (days < 7) return m.daysAgo({ days: String(days) })
	const sameYear = date.getFullYear() === new Date().getFullYear()
	return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) })
}

function meetingTargetOf(entry: MeetingEntry): MeetingTarget {
	return { folder: entry.folder, id: entry.id, name: entry.name }
}

interface RowMenuState {
	/** media to re-transcribe: the original file, else the project folder's copy; null when neither */
	sourcePath: string | null
	sourceExists: boolean
}

/** One meeting row; exported for the row-menu tests. */
export function RecentRow({
	entry,
	active,
	onOpen,
	onDeleted,
	onRenamed,
}: {
	entry: MeetingEntry
	active: boolean
	onOpen: () => void
	onDeleted: () => void
	onRenamed: () => void
}) {
	const { queue, preference } = useSession()
	const [menu, setMenu] = useState<RowMenuState>({ sourcePath: null, sourceExists: false })
	const [renaming, setRenaming] = useState(false)
	const [retranscribing, setRetranscribing] = useState(false)
	const [draftName, setDraftName] = useState(entry.name)
	// A running or waiting job of this meeting: the row shows its progress instead of looking idle.
	const live = queue.jobs.find((job) => job.meeting?.folder === entry.folder && (job.status === 'running' || job.status === 'queued'))
	const liveProgress = live?.status === 'running' ? Math.round(live.progress) : null

	// The list is built from names only, so the media is located lazily — the first time the row's
	// menu opens — to decide whether "Re-transcribe" can do anything. The original file wins; the
	// project folder's copy keeps re-transcribing possible once the original is gone.
	const loadSource = useCallback(async () => {
		const active = entry.variants.find((variant) => variant.id === entry.activeVariantId) ?? entry.variants[0]
		const record = active ? await readMeetingVariant(entry.folder, active) : null
		let sourceExists = false
		try {
			sourceExists = !!record?.sourcePath && (await fs.exists(record.sourcePath))
		} catch (error) {
			console.warn('failed to check source file:', error)
		}
		if (record && sourceExists) {
			setMenu({ sourcePath: record.sourcePath, sourceExists: true })
			return
		}
		const copy = await meetingMediaPath(entry.folder)
		setMenu({ sourcePath: copy ?? (record?.sourcePath || null), sourceExists: !!copy })
	}, [entry.folder, entry.variants, entry.activeVariantId])

	async function reveal() {
		try {
			await invoke('open_path', { path: entry.folder })
		} catch (error) {
			console.warn('failed to reveal transcript:', error)
		}
	}

	// The two deletions the dialogs promise: one transcript variant (the row and its media stay)
	// and the whole meeting with its media (the row goes). Each confirmation names exactly what
	// is removed, and a removal that fails is named and leaves everything in place.
	async function removeVariant() {
		const variant = entry.variants.find((candidate) => candidate.id === entry.activeVariantId) ?? entry.variants[0]
		if (!variant) return
		const confirmed = await dialog.ask(m.deleteTranscriptionBody({ name: entry.name }), {
			title: m.deleteTranscription(),
			kind: 'warning',
		})
		if (!confirmed) return
		// An open meeting follows the queue so its pane stays truthful; a closed one talks to the
		// store directly. Neither releases the playback holds: a variant removal deletes only the
		// record file, and the meeting's media — what the player holds — stays open.
		const open = queue.jobs.find((job) => job.meeting?.folder === entry.folder)
		const removed = open ? await queue.deleteVariant(open.id, variant.id) : await deleteMeetingVariant(entry.folder, variant.id)
		if (!removed) {
			toast.error(m.deleteTranscriptionFailed({ name: entry.name }), {
				description: m.deleteFailedInUse(),
				position: 'bottom-center',
			})
			return
		}
		if (!open) notifyTranscriptsChanged()
		onDeleted()
	}

	async function removeMeeting() {
		const confirmed = await dialog.ask(m.deleteMeetingBody({ name: entry.name }), {
			title: entry.variants.length === 0 ? m.deleteRecording() : m.deleteMeeting(),
			kind: 'warning',
		})
		if (!confirmed) return
		// Playback is released first and the removal retried once, so deleting right after
		// listening cannot fail on the app's own holds.
		const removed = await deleteWithPlaybackHoldsReleased(entry.folder, () => deleteMeeting(entry.folder))
		if (!removed) {
			toast.error(m.deleteMeetingFailed({ name: entry.name }), {
				description: m.deleteFailedInUse(),
				position: 'bottom-center',
			})
			return
		}
		// The queue hears the store change and closes this meeting's open view, if any.
		notifyTranscriptsChanged()
		onDeleted()
	}

	function retranscribe() {
		if (!menu.sourcePath || !menu.sourceExists) return
		// A meeting that is already open grows a variant in place, so the bar above the transcript
		// updates. Only a meeting outside the session needs a queue row of its own.
		const open = queue.jobs.find((job) => job.meeting?.folder === entry.folder)
		if (open) {
			void queue.rerunMeeting(open.id, { modelPath: preference.modelPath ?? null, language: preference.modelOptions.lang })
			return
		}
		// Re-transcribing appends a variant to this meeting instead of creating another row.
		queue.enqueue([{ name: entry.name, path: menu.sourcePath, projectName: entry.name, meeting: meetingTargetOf(entry) }])
	}

	async function commitRename() {
		const next = draftName.trim()
		setRenaming(false)
		if (!next || next === entry.name) return
		if (await renameMeeting(entry.folder, next)) onRenamed()
	}

	if (renaming) {
		return (
			<div className="flex items-center rounded-xl bg-muted px-2 py-1.5">
				<input
					autoFocus
					value={draftName}
					onChange={(event) => setDraftName(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === 'Enter') void commitRename()
						if (event.key === 'Escape') setRenaming(false)
					}}
					onBlur={() => void commitRename()}
					aria-label={m.transcriptName()}
					className="h-7 w-full min-w-0 rounded-lg border border-ring/40 bg-background px-2 text-[13px] text-foreground outline-none"
				/>
			</div>
		)
	}

	return (
		<div className={cn('group relative flex items-center rounded-xl transition-colors duration-150', active ? 'bg-muted' : 'hover:bg-muted/60')}>
			<RetranscribeDialog open={retranscribing} onOpenChange={setRetranscribing} name={entry.name} onConfirm={retranscribe} />
			<button type="button" onClick={onOpen} title={entry.name} className="min-w-0 flex-1 cursor-pointer px-3 py-2 text-start">
				<p className="truncate text-[13px] font-medium text-foreground">{entry.name}</p>
				<p className="mt-0.5 truncate text-[11px] text-muted-foreground">
					{live ? (
						<span className="inline-flex items-center gap-1.5">
							{live.status === 'running' && <Spinner className="h-3 w-3" />}
							{live.status === 'running' ? `${m.transcribing()} ${liveProgress}%` : m.queued()}
						</span>
					) : (
						<>
							{relativeDate(entry.createdAt)}
							{entry.variants.length > 1
								? ` · ${m.variantCount({ count: String(entry.variants.length) })}`
								: entry.variants.length === 0
									? ` · ${m.noTranscript()}`
									: ''}
						</>
					)}
				</p>
				{live?.status === 'running' && (
					<span
						role="progressbar"
						aria-label={entry.name}
						aria-valuemin={0}
						aria-valuemax={100}
						aria-valuenow={liveProgress ?? 0}
						className="mt-1 flex h-[3px] w-full overflow-hidden rounded-full bg-muted-foreground/15">
						<span
							className="h-full rounded-full bg-primary/70 transition-[width] duration-300"
							style={{ width: `${Math.max(2, liveProgress ?? 0)}%` }}
						/>
					</span>
				)}
			</button>

			<DropdownMenu
				onOpenChange={(open) => {
					if (open) void loadSource()
				}}>
				<DropdownMenuTrigger asChild>
					<button
						type="button"
						aria-label={m.transcriptActions()}
						className={cn(
							'me-1.5 flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-opacity duration-150',
							'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 hover:text-foreground',
						)}>
						<MoreHorizontal className="h-4 w-4" />
					</button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-48">
					<DropdownMenuItem disabled={!menu.sourceExists} onSelect={() => setRetranscribing(true)}>
						{m.reTranscribe()}
					</DropdownMenuItem>
					<DropdownMenuItem
						onSelect={() => {
							setDraftName(entry.name)
							setRenaming(true)
						}}>
						{m.rename()}
					</DropdownMenuItem>
					<DropdownMenuItem onSelect={() => void reveal()}>{m.showInFolder()}</DropdownMenuItem>
					<DropdownMenuSeparator />
					<DropdownMenuItem
						className="text-destructive focus:text-destructive"
						disabled={entry.variants.length === 0}
						onSelect={() => void removeVariant()}>
						{m.deleteTranscription()}
					</DropdownMenuItem>
					<DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => void removeMeeting()}>
						{m.deleteMeeting()}
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
		</div>
	)
}

/** One job from the running session — it shows up the moment it is queued, not when it is saved. */
function SessionRow({ job, active, onOpen, onCancel }: { job: Job; active: boolean; onOpen: () => void; onCancel: () => void }) {
	const preference = usePreferenceProvider()
	const status =
		job.status === 'running'
			? `${m.transcribing()} ${Math.round(job.progress)}%`
			: job.status === 'queued'
				? m.queued()
				: job.status === 'error'
					? m.error()
					: job.status === 'cancelled'
						? m.cancel()
						: ''
	const cancellable = job.status === 'running' || job.status === 'queued'
	// Only the run's own stamps: the queue snapshots model and language when the run
	// starts (lastRun), so the row describes what the run actually uses — never the
	// live selection. A queued row carries a per-run choice (runModelPath) from the
	// queue; a plain enqueue shows them from the moment its run starts.
	const model = job.lastRunModelPath ?? job.runModelPath
	const language = job.lastRunLanguage ?? job.runLanguage
	const modelName = model ? modelDisplayName(preference.modelDisplayNames, model) : null
	const runDetails =
		job.status === 'running' || job.status === 'queued' ? [modelName, language ? language.toUpperCase() : null].filter(Boolean).join(' · ') : ''

	return (
		<div className={cn('group relative flex items-center rounded-xl transition-colors duration-150', active ? 'bg-muted' : 'hover:bg-muted/60')}>
			<button type="button" onClick={onOpen} title={job.name} className="min-w-0 flex-1 cursor-pointer px-3 py-2 text-start">
				<p className="truncate text-[13px] font-medium text-foreground">{job.name}</p>
				{status && (
					<p className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] text-muted-foreground">
						{job.status === 'running' && <Spinner className="h-3 w-3" />}
						<span className="truncate">
							{status}
							{runDetails && ` · ${runDetails}`}
						</span>
					</p>
				)}
			</button>
			{cancellable && (
				<button
					type="button"
					onClick={onCancel}
					aria-label={`${m.cancel()} ${job.name}`}
					title={m.cancel()}
					className="me-1.5 flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors duration-150 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70">
					<X className="h-3.5 w-3.5" />
				</button>
			)}
		</div>
	)
}

/**
 * The recents list, windowed: only the rows near the viewport are mounted, so a folder holding
 * hundreds of projects costs the same to render as one holding ten.
 */
function RecentsList({
	entries,
	activeFolder,
	activeName,
	onOpen,
	onChanged,
}: {
	entries: MeetingEntry[]
	activeFolder: string | null
	activeName: string | null
	onOpen: (entry: MeetingEntry) => void
	onChanged: () => void
}) {
	const scrollRef = useRef<HTMLDivElement>(null)
	// Day headings interleave with the rows: one flat list keeps the virtualizer simple, and the
	// headings are what make "newest first" legible as days instead of an undifferentiated stream.
	const rows = useMemo(() => {
		const flat: ({ kind: 'day'; day: string; key: string } | { kind: 'entry'; entry: MeetingEntry; key: string })[] = []
		for (const group of groupMeetingsByDay(entries)) {
			flat.push({ kind: 'day', day: group.day, key: `day:${group.day}` })
			for (const entry of group.entries) flat.push({ kind: 'entry', entry, key: entry.folder })
		}
		return flat
	}, [entries])
	const virtualizer = useVirtualizer({
		count: rows.length,
		getScrollElement: () => scrollRef.current,
		estimateSize: (index) => (rows[index]?.kind === 'day' ? DAY_HEADER_HEIGHT : ROW_HEIGHT),
		getItemKey: (index) => rows[index]?.key ?? index,
		// A row grows when its name wraps, and shrinks while it is being renamed.
		measureElement: (element) => element.getBoundingClientRect().height,
		overscan: 8,
	})

	return (
		<div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
			<div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
				{virtualizer.getVirtualItems().map((item) => {
					const row = rows[item.index]
					if (!row) return null
					const active = row.kind === 'entry' && row.entry.folder === activeFolder
					return (
						<div
							key={item.key}
							ref={virtualizer.measureElement}
							data-index={item.index}
							className="absolute inset-x-0 top-0"
							style={{ transform: `translateY(${item.start}px)` }}>
							{row.kind === 'day' ? (
								<p className="px-3 pt-3 pb-1 text-[11px] font-medium tracking-[0.08em] text-muted-foreground tabular-nums">{row.day}</p>
							) : (
								<RecentRow
									entry={active && activeName ? { ...row.entry, name: activeName } : row.entry}
									active={active}
									onOpen={() => onOpen(row.entry)}
									onDeleted={onChanged}
									onRenamed={onChanged}
								/>
							)}
						</div>
					)
				})}
			</div>
		</div>
	)
}

export default function RecentsSidebar() {
	const { queue, startNew, preference } = useSession()
	const { updateApp, availableUpdate } = useContext(UpdaterContext)
	const { width, dragging, handleProps } = useResizableWidth()
	const [entries, setEntries] = useState<MeetingEntry[]>([])
	const [query, setQuery] = useState('')

	const refresh = useCallback(() => {
		void listMeetings(preference.projectsPath).then(setEntries)
	}, [preference.projectsPath])

	useEffect(() => {
		refresh()
		// Saves happen inside the queue; deletes happen in other rows. Both announce themselves.
		window.addEventListener(TRANSCRIPTS_CHANGED_EVENT, refresh)
		return () => window.removeEventListener(TRANSCRIPTS_CHANGED_EVENT, refresh)
	}, [refresh])

	// Jobs of the open session the store does not know about yet (still queued or running, finished
	// with saving switched off) plus every active re-transcription, which already has a saved path.
	const liveJobs = useMemo(
		() => queue.jobs.filter((job) => job.status === 'running' || job.status === 'queued' || (!job.savedPath && !job.hydrated)),
		[queue.jobs],
	)

	const filtered = useMemo(() => {
		const needle = query.trim().toLowerCase()
		if (!needle) return entries
		return entries.filter((entry) => entry.name.toLowerCase().includes(needle))
	}, [entries, query])

	const activeFolder = queue.selectedJob?.meeting?.folder ?? null

	async function open(entry: MeetingEntry) {
		// Availability is checked here so a variant whose record disappeared is skipped instead
		// of opening a blank pane; the selector still lists it as unavailable.
		const variants = await variantsWithAvailability(entry.folder, entry.variants)
		const active = variants.find((variant) => variant.id === entry.activeVariantId && variant.available) ?? variants.find((variant) => variant.available)
		if (!active) {
			// A recording whose transcriptions were all deleted: open it ready to be transcribed
			// again, from the copy of the audio the meeting kept.
			const audio = await meetingMediaPath(entry.folder)
			if (!audio) return
			queue.hydrate(
				{
					version: TRANSCRIPT_VERSION,
					name: entry.name,
					sourcePath: entry.sourcePath,
					createdAt: entry.createdAt.toISOString(),
					segments: [],
					modelPath: null,
				},
				'',
				audio,
				undefined,
				{ target: meetingTargetOf(entry), variants: [], activeVariantId: '' },
			)
			return
		}
		const record = await readMeetingVariant(entry.folder, active)
		if (!record) return
		// The meeting title is canonical. Older records may still carry another name.
		const projectRecord = record.name === entry.name ? record : { ...record, name: entry.name }
		// Resolved here rather than in the queue so `hydrate` stays synchronous.
		queue.hydrate(projectRecord, await variantRecordPath(entry.folder, active), await resolveMeetingVariantAudio(entry.folder, active), undefined, {
			target: meetingTargetOf(entry),
			variants,
			activeVariantId: active.id,
		})
	}

	return (
		<aside className="relative flex h-full shrink-0 flex-col border-r border-border" style={{ width, direction: getTextDirection() }}>
			{/* Titlebar strip: hosts the toggle beside the macOS traffic lights (ChatGPT style). */}
			<div data-tauri-drag-region className="h-14 shrink-0" />
			{/* Codex-style: the wordmark gets its own row under the titlebar strip. */}
			<div className="px-4 pt-0.5 pb-2">
				<span className="select-none text-[17px] font-semibold tracking-[-0.03em] text-foreground">{m.appTitle()}</span>
			</div>
			<div className="px-2">
				<button
					type="button"
					onClick={startNew}
					className="flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-[13px] font-medium text-foreground transition-colors duration-150 hover:bg-muted/60">
					<Plus className="h-4 w-4 text-muted-foreground" strokeWidth={1.75} />
					{m.newTranscription()}
				</button>
			</div>

			{entries.length > 8 && (
				<div className="relative mt-2 px-3">
					<Search className="pointer-events-none absolute start-6 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
					<input
						autoComplete="off"
						autoCorrect="off"
						autoCapitalize="none"
						spellCheck={false}
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder={m.searchRecents()}
						className="h-8 w-full rounded-full border border-border bg-transparent ps-7 pe-3 text-[13px] text-foreground outline-none placeholder:text-muted-foreground focus:border-ring/40"
					/>
				</div>
			)}

			{liveJobs.length > 0 && (
				<>
					<p className="px-4 pt-4 pb-2 text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">{m.inProgress()}</p>
					<div className="px-2">
						{liveJobs.map((job) => (
							<SessionRow
								key={job.id}
								job={job}
								active={job.id === queue.selectedId}
								onOpen={() => queue.selectJob(job.id)}
								onCancel={() => queue.cancelJob(job.id)}
							/>
						))}
					</div>
				</>
			)}

			<p className="px-4 pt-4 pb-2 text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">{m.recents()}</p>

			{filtered.length === 0 ? (
				<div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
					<p className="px-3 py-2 text-[13px] text-muted-foreground">{entries.length === 0 ? m.noRecentTranscripts() : m.noMatches()}</p>
				</div>
			) : (
				<RecentsList
					entries={filtered}
					activeFolder={activeFolder}
					activeName={queue.selectedJob?.name ?? null}
					onOpen={(entry) => void open(entry)}
					onChanged={refresh}
				/>
			)}

			{/* Footer, ChatGPT-style: Settings row with a small update badge when one is waiting. */}
			<div className="mt-auto border-t border-border/60 p-2">
				<div className="flex items-center gap-1">
					<button
						type="button"
						onClick={() => openSettingsSection('')}
						className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] font-medium text-foreground transition-colors duration-150 hover:bg-muted/60">
						<Settings className="h-4 w-4 text-muted-foreground" strokeWidth={1.75} />
						{m.settings()}
					</button>
					<Tooltip>
						<TooltipTrigger asChild>
							<button
								type="button"
								aria-label={m.phone()}
								onClick={() => openSettingsSection('phone')}
								className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-xl transition-colors duration-150 hover:bg-muted/60">
								<Smartphone className="h-4 w-4 text-muted-foreground" strokeWidth={1.75} />
							</button>
						</TooltipTrigger>
						<TooltipContent side="top">{m.phone()}</TooltipContent>
					</Tooltip>
					{availableUpdate && (
						<Tooltip>
							<TooltipTrigger asChild>
								<button
									type="button"
									aria-label={m.updateVersion()}
									onClick={updateApp}
									className="me-1 flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-primary text-primary-foreground transition-opacity duration-150 hover:opacity-90">
									<Download className="h-3.5 w-3.5" />
								</button>
							</TooltipTrigger>
							<TooltipContent side="top">{m.updateVersion()}</TooltipContent>
						</Tooltip>
					)}
				</div>
			</div>

			{/* Drag edge: grab anywhere along the border to resize, double-click to reset. */}
			<div
				role="separator"
				aria-orientation="vertical"
				aria-label={m.resizeSidebar()}
				{...handleProps}
				className={cn(
					'absolute inset-y-0 right-0 z-20 w-1.5 translate-x-1/2 cursor-col-resize touch-none',
					'after:absolute after:inset-y-0 after:left-1/2 after:w-px after:-translate-x-1/2 after:bg-primary/60 after:opacity-0 after:transition-opacity after:duration-150 hover:after:opacity-100',
					dragging && 'after:opacity-100',
				)}
			/>
		</aside>
	)
}

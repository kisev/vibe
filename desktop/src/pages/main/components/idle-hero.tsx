import { AnimatePresence, motion } from 'framer-motion'
import { invoke } from '@tauri-apps/api/core'
import { FolderOpen, Globe, Link2, Mic, Plus, Square, Upload, X } from 'lucide-react'
import { siFacebook, siInstagram, siTiktok, siX, siYoutube } from 'simple-icons'
import { useEffect, useRef, useState } from 'react'
import { m } from '~/paraglide/messages.js'
import AudioDeviceInput from '~/components/audio-device-input'
import RecordingIndicator from '~/components/recording-feedback'
import { RecordingDeviceLevels } from '~/components/recording-device-levels'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Spinner } from '~/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { cn } from '~/lib/style'
import { parseMediaLinks } from '~/lib/ytdlp'
import { openMeetingBrowser, openMeetingLink, resolveMeetingAddress } from '~/lib/meeting-browser'
import { useSession, type IdlePanel } from '../session'
import QuietRow from './quiet-row'

/** One segment of the joined source switcher: icon-only keys, the active one reads as raised. */
function Segment({ active, label, onClick, children }: { active?: boolean; label: string; onClick: () => void; children: React.ReactNode }) {
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<button
					type="button"
					aria-pressed={active}
					aria-label={label}
					onClick={onClick}
					className={cn(
						'inline-flex h-10 w-14 cursor-pointer items-center justify-center rounded-full transition-colors duration-150',
						active ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
					)}>
					{children}
				</button>
			</TooltipTrigger>
			<TooltipContent side="bottom">{label}</TooltipContent>
		</Tooltip>
	)
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`
	const units = ['KB', 'MB', 'GB']
	let value = bytes / 1024
	let unit = 0
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024
		unit += 1
	}
	return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}

function deviceRow(device: { name: string; isInput: boolean }) {
	return { name: device.name, role: device.isInput ? ('microphone' as const) : ('system' as const) }
}

function RecordPanel() {
	const { recording, preference } = useSession()
	/** Expected size of an hour of recording, resolved by opening each selected device's format. */
	const [diskUse, setDiskUse] = useState<number | null>(null)

	useEffect(() => {
		// The recording hook loads audio devices for this tab only.
		preference.setHomeTab('record')
	}, [])

	const selectedNames = recording.selectedDevices.map((device) => device.name)
	const selectedKey = selectedNames.join('\u0000')
	// The estimate probes the devices as they are this render; the ref keeps that set available to
	// the effect without re-running it on every unrelated render (the array is rebuilt each time).
	const selectedForEstimate = useRef(recording.selectedDevices)
	selectedForEstimate.current = recording.selectedDevices
	useEffect(() => {
		if (recording.isRecording || selectedForEstimate.current.length === 0) {
			setDiskUse(null)
			return
		}
		let cancelled = false
		void invoke<number>('estimate_recording_disk_use', { devices: selectedForEstimate.current, seconds: 3600 })
			.then((bytes) => {
				if (!cancelled) setDiskUse(bytes)
			})
			.catch((error) => {
				// The estimate is a courtesy; a probe failure must not disturb the recording screen.
				console.error('estimate_recording_disk_use failed:', error)
			})
		return () => {
			cancelled = true
		}
	}, [recording.isRecording, selectedKey])

	if (recording.isRecording) {
		// The recorder's own list is authoritative: `record_level` events carry these names, and the
		// pickers may re-resolve on focus while the run keeps capturing its original set.
		const activeDevices =
			recording.ownsRecording && recording.recordingDevices.length > 0 ? recording.recordingDevices : recording.selectedDevices
		const activeRows = activeDevices.map(deviceRow)
		const inputNames = activeDevices.filter((device) => device.isInput).map((device) => device.name)
		const outputNames = activeDevices.filter((device) => !device.isInput).map((device) => device.name)
		return (
			<div className="flex w-full flex-col items-center gap-4 py-2.5">
				<RecordingIndicator
					startedAt={recording.startedAt}
					microphoneName={inputNames.length ? inputNames.join(', ') : m.noRecord()}
					systemName={outputNames.length ? outputNames.join(', ') : m.noRecord()}
					sources={[...(inputNames.length ? (['microphone'] as const) : []), ...(outputNames.length ? (['system'] as const) : [])]}
					showMeters={false}
				/>
				<RecordingDeviceLevels active devices={activeRows} />
				<p className="text-[12px] text-muted-foreground">{m.recordingTrackCount({ count: String(activeRows.length) })}</p>
				<Button onClick={() => recording.stopRecord()} className="h-10 w-full rounded-xl">
					<Square className="h-3.5 w-3.5 fill-current" />
					{m.stopRecording()}
				</Button>
			</div>
		)
	}

	return (
		// Device labels become eyebrows and the triggers drop to h-10 so the panel stays a compact
		// tool row instead of a form.
		<div
			className={cn(
				'flex w-full flex-col gap-4 py-2.5',
				'[&_label]:text-[11px] [&_label]:font-medium [&_label]:tracking-[0.08em] [&_label]:text-muted-foreground [&_label]:uppercase',
			)}>
			<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
				<AudioDeviceInput
					type="input"
					devices={recording.devices}
					selected={recording.inputDevices}
					onChange={recording.setInputDevices}
					unavailableNames={recording.inputUnavailableNames}
					hiddenNames={recording.hiddenInputDevices}
					onHide={recording.hideInputDevice}
					onRestore={recording.restoreInputDevice}
					onOpen={() => void recording.refreshDevices()}
				/>
				<AudioDeviceInput
					type="output"
					devices={recording.devices}
					selected={recording.outputDevices}
					onChange={recording.setOutputDevices}
					unavailableNames={recording.outputUnavailableNames}
					hiddenNames={recording.hiddenOutputDevices}
					onHide={recording.hideOutputDevice}
					onRestore={recording.restoreOutputDevice}
					onOpen={() => void recording.refreshDevices()}
				/>
			</div>
			{selectedNames.length > 0 && (
				<div className="space-y-2 rounded-xl border border-border/60 bg-background/40 p-3">
					<RecordingDeviceLevels active={false} devices={recording.selectedDevices.map(deviceRow)} />
					<div className="flex items-baseline justify-between gap-3 text-[12px] text-muted-foreground">
						<span>{m.recordingTrackCount({ count: String(selectedNames.length) })}</span>
						{diskUse !== null && <span>{m.estimatedDiskUse({ size: formatBytes(diskUse) })}</span>}
					</div>
				</div>
			)}
			<Button
				onClick={() => recording.startRecord()}
				disabled={
					!preference.modelPath ||
					(recording.selectedDevices.length === 0 &&
						recording.inputUnavailableNames.length === 0 &&
						recording.outputUnavailableNames.length === 0)
				}
				className="h-10 w-full rounded-xl disabled:opacity-40">
				<Mic className="h-4 w-4" />
				{m.startRecord()}
			</Button>
		</div>
	)
}

// Bundled monochrome brand marks of the most-used yt-dlp sources — fills the panel with a
// "works with" row instead of dead space. Rendered tiny and muted so it stays quiet.
const linkSources: { title: string; path: string }[] = [
	{ title: siYoutube.title, path: siYoutube.path },
	{ title: siTiktok.title, path: siTiktok.path },
	{ title: siInstagram.title, path: siInstagram.path },
	{ title: siX.title, path: siX.path },
	{ title: siFacebook.title, path: siFacebook.path },
]

/** Open any https link in the embedded browser, which lives in its own window. */
function BrowserPanel() {
	const [url, setUrl] = useState('')
	const [error, setError] = useState<string | null>(null)

	async function open() {
		// A web link opens in the embedded window; a Zoom/Teams/Webex scheme is mapped by Rust the
		// same way it maps one arriving from the system. Both forms come from the shared resolver.
		const target = resolveMeetingAddress(url)
		setError(null)
		if (!target) return
		try {
			if (target.kind === 'web') await openMeetingBrowser(target.url)
			else await openMeetingLink(target.url)
			setUrl('')
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : String(reason))
		}
	}

	return (
		<div className="flex w-full flex-col gap-3">
			<div className="flex gap-2">
				<Input
					value={url}
					onChange={(event) => setUrl(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === 'Enter' && url.trim()) void open()
					}}
					placeholder={m.meetingBarAddress()}
					className="h-10 min-w-0 rounded-xl px-3.5 text-sm"
				/>
				<Button onClick={() => void open()} disabled={url.trim().length === 0} className="h-10 shrink-0 rounded-xl px-4">
					{m.openInVibe()}
				</Button>
			</div>
			<p className={cn('min-h-[18px] text-[12px]', error ? 'text-destructive' : 'text-muted-foreground')}>{error ?? m.browserAllowedHostsInfo()}</p>
		</div>
	)
}

function LinkPanel() {
	const { link, preference } = useSession()

	if (link.downloadingAudio) {
		const percent = link.ytdlpProgress ?? 0
		// yt-dlp reports nothing until the stream starts; show motion rather than a stuck 0%.
		const started = percent > 0
		return (
			<div className="flex w-full flex-col items-center gap-4 py-2.5">
				<span className="relative flex h-12 w-12 items-center justify-center rounded-full bg-background/70 text-foreground shadow-sm">
					<span aria-hidden className="absolute inset-0 animate-ping rounded-full bg-foreground/5" />
					<Link2 className="h-5 w-5" />
				</span>

				<div className="w-full max-w-sm space-y-2">
					<div className="flex items-baseline justify-between gap-3">
						<span className="truncate text-[13px] font-medium text-foreground">{m.downloading({ progress: String(percent) })}</span>
						<span className="shrink-0 font-mono text-[12px] tabular-nums text-muted-foreground">{started ? `${percent}%` : '—'}</span>
					</div>

					<div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
						{started ? (
							<div className="h-full rounded-full bg-foreground transition-[width] duration-300 ease-out" style={{ width: `${percent}%` }} />
						) : (
							// Indeterminate: a short bar sweeping the track while we wait for the first byte.
							<div className="download-sweep h-full w-1/3 rounded-full bg-foreground/70" />
						)}
					</div>

					{link.batch && (
						<p dir="ltr" className="truncate text-center text-[12px] text-muted-foreground/80">
							{link.batch.total > 1 && (
								<span className="me-2 font-medium text-muted-foreground">
									{m.linkOfTotal({ current: String(link.batch.index + 1), total: String(link.batch.total) })}
								</span>
							)}
							{link.batch.url}
						</p>
					)}
				</div>

				<Button
					variant="ghost"
					size="sm"
					onClick={() => link.cancelYtDlpDownload()}
					className="h-8 rounded-full px-4 text-[13px] font-medium text-muted-foreground hover:bg-destructive/10 hover:text-destructive">
					{m.cancel()}
				</Button>
			</div>
		)
	}

	return (
		<motion.div layout className="flex w-full flex-col items-center gap-5 py-2.5">
			<motion.div layout="position" className="flex w-full items-center gap-3">
				<div className="relative min-w-0 flex-1">
					<Input
						type="text"
						value={link.audioUrl}
						onChange={(event) => link.setAudioUrl(event.target.value)}
						onKeyDown={(event) => (event.key === 'Enter' ? void link.downloadAudio() : null)}
						// Several links pasted together go straight into the list; one stays in the box.
						onPaste={(event) => {
							const pasted = event.clipboardData.getData('text')
							if (parseMediaLinks(pasted).length < 2) return
							event.preventDefault()
							link.queueLinks(`${link.audioUrl} ${pasted}`)
						}}
						// Short enough to stay fully readable when the window is narrow.
						placeholder={link.queuedLinks.length ? m.pasteAnotherLink() : m.pasteMediaLink()}
						className={cn('h-10 min-w-0 rounded-xl px-3.5 text-sm', link.audioUrl && 'pe-10')}
					/>
					{/* The way to build a list by hand: park this link and type the next one. */}
					{link.audioUrl && (
						<Tooltip>
							<TooltipTrigger asChild>
								<button
									type="button"
									aria-label={m.addLink()}
									onClick={() => link.queueLinks()}
									className="absolute end-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/80">
									<Plus className="h-4 w-4" />
								</button>
							</TooltipTrigger>
							<TooltipContent>{m.addLink()}</TooltipContent>
						</Tooltip>
					)}
				</div>
				<Button
					onClick={() => link.downloadAudio()}
					disabled={!preference.modelPath || link.pendingLinks.length === 0}
					// Wide enough for the count, so the box beside it never changes size.
					className="h-10 w-32 shrink-0 rounded-xl px-4 disabled:opacity-40">
					{m.transcribe()}
					{link.pendingLinks.length > 1 && (
						<span className="rounded-full bg-primary-foreground/20 px-1.5 text-[11px] font-semibold tabular-nums">{link.pendingLinks.length}</span>
					)}
				</Button>
			</motion.div>

			{/* Links waiting their turn, each removable until the run starts. The list keeps the */}
			{/* card's width and scrolls vertically once it holds more than a few, so nothing else */}
			{/* moves; rows slide in and out, and the card's own re-centring is animated with them. */}
			<AnimatePresence initial={false}>
				{link.queuedLinks.length > 0 && (
					<motion.ul key="queued-links" layout className="flex max-h-28 w-full flex-col gap-1 overflow-y-auto overscroll-contain">
						<AnimatePresence initial={false}>
							{link.queuedLinks.map((url) => (
								<motion.li
									key={url}
									layout
									initial={{ height: 0, opacity: 0 }}
									animate={{ height: 'auto', opacity: 1 }}
									exit={{ height: 0, opacity: 0 }}
									transition={{ duration: 0.18, ease: 'easeOut' }}
									className="group shrink-0 overflow-hidden rounded-lg text-[13px] text-muted-foreground transition-colors duration-150 hover:bg-muted/60">
									<div className="flex items-center gap-2.5 px-2 py-1">
										<Link2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground/70" />
										<span dir="ltr" className="min-w-0 flex-1 truncate text-start text-foreground/90">
											{url}
										</span>
										<button
											type="button"
											aria-label={m.removeLink()}
											onClick={() => link.removeQueuedLink(url)}
											className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md opacity-0 transition-opacity duration-150 group-hover:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/80">
											<X className="h-3.5 w-3.5" />
										</button>
									</div>
								</motion.li>
							))}
						</AnimatePresence>
					</motion.ul>
				)}
			</AnimatePresence>

			<motion.div layout="position" className="flex flex-col items-center gap-3">
				<p className="text-[11px] font-medium tracking-[0.08em] text-muted-foreground/80 uppercase">{m.worksWith()}</p>
				<div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-3 text-muted-foreground/70">
					{linkSources.map((source) => (
						<Tooltip key={source.title}>
							<TooltipTrigger asChild>
								<svg
									viewBox="0 0 24 24"
									aria-label={source.title}
									role="img"
									className="h-[18px] w-[18px] transition-colors duration-150 hover:text-foreground">
									<path d={source.path} fill="currentColor" />
								</svg>
							</TooltipTrigger>
							<TooltipContent side="bottom">{source.title}</TooltipContent>
						</Tooltip>
					))}
					<span className="text-[12px] text-muted-foreground/70">{m.moreSources()}</span>
				</div>
			</motion.div>
		</motion.div>
	)
}

export default function IdleHero() {
	const { dragging, browse, collectingFolder, panel, setPanel, link, recording } = useSession()

	function selectPanel(next: IdlePanel) {
		if (recording.isRecording || next === panel) return
		setPanel(next)
		if (next === 'link') void link.switchToLinkTab()
	}

	return (
		// One optical column: pills, active source and quiet row all span max-w-xl with a 20px rhythm.
		// The extra bottom padding lifts the column above the true centre — optically centred reads better.
		<div className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center gap-5 px-6 pt-4 pb-[30vh]">
			{/* Joined source switcher: one control, three keys; the active source replaces the drop area. */}
			<div className="mx-auto inline-flex items-center gap-1 rounded-full border border-border bg-muted/60 p-1">
				<Segment active={panel === 'none'} label={m.fromFile()} onClick={() => selectPanel('none')}>
					<FolderOpen className="h-[18px] w-[18px]" />
				</Segment>
				<Segment active={panel === 'record'} label={m.record()} onClick={() => selectPanel('record')}>
					<Mic className="h-[18px] w-[18px]" />
				</Segment>
				<Segment active={panel === 'link'} label={m.fromLink()} onClick={() => selectPanel('link')}>
					<Link2 className="h-[18px] w-[18px]" />
				</Segment>
				{/* The embedded browser is a destination of its own, not a Settings sub-page. */}
				<Segment active={panel === 'browser'} label={m.meetingBrowserTitle()} onClick={() => selectPanel('browser')}>
					<Globe className="h-[18px] w-[18px]" />
				</Segment>
			</div>

			{/* Fixed-height slot sized to the drop zone so switching sources never moves the pills or the quiet row. */}
			<div className="flex min-h-[220px] w-full flex-col justify-center">
				<AnimatePresence mode="wait" initial={false}>
					{panel === 'none' ? (
						<motion.button
							key="drop"
							type="button"
							onClick={() => void browse()}
							initial={{ opacity: 0, y: 6 }}
							animate={{ opacity: 1, y: 0 }}
							exit={{ opacity: 0, y: -6 }}
							transition={{ duration: 0.18, ease: 'easeOut' }}
							className={cn(
								'group relative cursor-pointer overflow-hidden rounded-[1.25rem] border-2 border-dashed transition-colors duration-150',
								dragging ? 'border-foreground/40' : 'border-border bg-muted/30 hover:border-foreground/25 hover:bg-muted/50',
							)}>
							{/* The aurora is drag feedback only — at rest the zone stays a quiet surface. */}
							<div
								className={cn(
									'aurora pointer-events-none absolute inset-0 transition-opacity duration-200',
									dragging ? 'opacity-100' : 'opacity-0',
								)}
							/>

							<div className="relative flex flex-col items-center gap-3.5 px-8 py-12 text-center">
								<span className="flex h-12 w-12 items-center justify-center rounded-full bg-background/70 text-foreground shadow-sm">
									{collectingFolder ? <Spinner className="h-5 w-5" /> : <Upload className="h-5 w-5" />}
								</span>
								<div className="space-y-1">
									<h1 className="text-xl font-semibold tracking-[-0.02em] text-foreground">{m.dropFilesHere()}</h1>
									<p className="text-[13px] text-muted-foreground">{m.orClickToBrowse()}</p>
								</div>
							</div>
						</motion.button>
					) : (
						<motion.div
							key={panel}
							initial={{ opacity: 0, y: 6 }}
							animate={{ opacity: 1, y: 0 }}
							exit={{ opacity: 0, y: -6 }}
							transition={{ duration: 0.18, ease: 'easeOut' }}
							// Same footprint as the drop zone so the composition stays anchored.
							className="flex min-h-[220px] w-full flex-col justify-center rounded-[1.25rem] border border-border bg-muted/30 px-7">
							{panel === 'record' && <RecordPanel />}
							{panel === 'link' && <LinkPanel />}
							{panel === 'browser' && <BrowserPanel />}
						</motion.div>
					)}
				</AnimatePresence>
			</div>

			<QuietRow />
		</div>
	)
}

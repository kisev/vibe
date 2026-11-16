import { convertFileSrc } from '@tauri-apps/api/core'
import { exists } from '@tauri-apps/plugin-fs'
import { Play, Square } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { m } from '~/paraglide/messages.js'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { Input } from '~/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import type { ConfidenceBand } from '~/lib/speaker-matching'
import type { SpeakerMemory, SpeakerMemoryEntry } from '~/lib/speaker-memory'
import type { SpeakerProfile } from '~/lib/speaker-profiles'
import type { SpeakerNames } from '~/lib/transcript'

/** An audio factory, injectable so component tests never touch a real media element. */
export type AudioFactory = (src: string) => HTMLAudioElement

export interface SpeakersPanelProps {
	open: boolean
	onOpenChange: (open: boolean) => void
	/** Every diarized speaker id, in display order. */
	speakers: number[]
	speakerNames?: SpeakerNames
	memory?: SpeakerMemory
	profiles: readonly SpeakerProfile[]
	/** A running transcript only shows; a finished one can be edited. */
	editable: boolean
	onAccept: (speaker: number) => void
	onReject: (speaker: number) => void
	onRename: (speaker: number, name: string) => void
	onChooseProfile: (speaker: number, profileId: string) => void
	onRemember: (speaker: number) => Promise<boolean> | boolean | void
	/** Fold `speaker` into another slot that matched the same profile. */
	onMerge?: (speaker: number, into: number) => void
	createAudio?: AudioFactory
}

function bandLabel(band: ConfidenceBand): string {
	switch (band) {
		case 0:
			return m.speakerBandDefinitelyNot()
		case 25:
			return m.speakerBandProbablyNot()
		case 50:
			return m.speakerBandPossibly()
		case 75:
			return m.speakerBandProbably()
		default:
			return m.speakerBandDefinitely()
	}
}

function stateBadge(entry: SpeakerMemoryEntry | undefined, hasName: boolean) {
	switch (entry?.state) {
		case 'auto':
		case 'accepted':
			return { label: m.speakerRecognized(), variant: 'default' as const }
		case 'confirm':
			return { label: m.speakerUnconfirmed(), variant: 'secondary' as const }
		case 'overridden':
			return { label: m.speakerNamedByYou(), variant: 'outline' as const }
		case 'rejected':
		case 'undetermined':
			// The row's name already reads "Could not determine"; a badge would repeat it.
			return null
		default:
			return hasName ? { label: m.speakerNamedByYou(), variant: 'outline' as const } : null
	}
}

/**
 * Excerpt paths the server wrote may be gone when the transcript is reopened
 * (the temp folder is pruned). A missing file reads as "no usable sample"
 * rather than a play button that silently does nothing.
 */
function useMissingExcerpts(paths: (string | undefined)[]): Set<string> {
	const [missing, setMissing] = useState<Set<string>>(() => new Set())
	const key = paths.filter(Boolean).join('|')
	useEffect(() => {
		let cancelled = false
		const unique = [...new Set(paths.filter((path): path is string => Boolean(path)))]
		void Promise.all(
			unique.map(async (path) => {
				try {
					return [path, await exists(path)] as const
				} catch {
					// Not a Tauri build (browser mock or tests): assume the file is there.
					return [path, true] as const
				}
			}),
		).then((entries) => {
			if (cancelled) return
			setMissing(new Set(entries.filter(([, present]) => !present).map(([path]) => path)))
		})
		return () => {
			cancelled = true
		}
	}, [key])
	return missing
}

/** A local path needs the asset protocol to load in the webview; a URL already works. */
function audioUrl(src: string): string {
	if (/^(https?|data|blob):/i.test(src)) return src
	try {
		return convertFileSrc(src)
	} catch {
		return src
	}
}

/** One shared audio element: starting a sample stops the previous one. */
function useExcerptPlayer(createAudio?: AudioFactory) {
	const [playing, setPlaying] = useState<number | null>(null)
	const audioRef = useRef<HTMLAudioElement | null>(null)

	const stop = () => {
		audioRef.current?.pause()
		audioRef.current = null
		setPlaying(null)
	}

	const play = (speaker: number, src: string) => {
		stop()
		const resolved = audioUrl(src)
		const audio = createAudio ? createAudio(resolved) : new Audio(resolved)
		audioRef.current = audio
		audio.onended = stop
		setPlaying(speaker)
		const started = audio.play()
		if (started && typeof started.catch === 'function') {
			void started.catch(() => stop())
		}
	}

	useEffect(() => () => audioRef.current?.pause(), [])

	return { playing, play, stop }
}

function SpeakerRow({
	speaker,
	name,
	entry,
	profiles,
	editable,
	playing,
	onPlay,
	onStop,
	onAccept,
	onReject,
	onRename,
	onChooseProfile,
	onRemember,
	mergeInto,
	onMerge,
	excerptAvailable,
}: {
	speaker: number
	name?: string
	entry?: SpeakerMemoryEntry
	profiles: readonly SpeakerProfile[]
	editable: boolean
	playing: boolean
	onPlay: () => void
	onStop: () => void
	onAccept: () => void
	onReject: () => void
	onRename: (name: string) => void
	onChooseProfile: (profileId: string) => void
	onRemember: () => void
	/** Another slot in this transcript that matched the same profile. */
	mergeInto?: { speaker: number; name?: string }
	onMerge?: () => void
	excerptAvailable: boolean
}) {
	const label = m.speakerPrefix()
	const shown = name?.trim() || m.speakerCouldNotDetermine()
	const badge = stateBadge(entry, Boolean(name?.trim()))
	// A user-typed name is the user's decision, not a proposal: showing the confidence of a match
	// that was not applied reads as if the app disagreed with the name.
	const matched = entry?.state === 'auto' || entry?.state === 'confirm' || entry?.state === 'accepted'
	const [draft, setDraft] = useState(name ?? '')
	useEffect(() => setDraft(name ?? ''), [name])
	const excerpt = entry?.excerpt
	const isPlaying = playing && excerpt !== undefined
	const canPlay = Boolean(excerpt) && excerptAvailable

	return (
		<li data-speaker={speaker} className="rounded-2xl border border-border/60 bg-card/50 p-3">
			<div className="flex items-start gap-3">
				<div className="min-w-0 flex-1">
					<div className="flex flex-wrap items-center gap-2">
						<span className="truncate text-sm font-semibold text-foreground">{shown}</span>
						{badge && <Badge variant={badge.variant}>{badge.label}</Badge>}
					</div>
					{matched && entry && (
						<p className="mt-1 text-[12px] text-muted-foreground">
							{m.speakerConfidencePercent({ percent: String(Math.round(entry.confidence)) })} · {bandLabel(entry.band)}
						</p>
					)}
					{matched && (entry?.profileName || entry?.runnerUp) && (
						<p className="mt-0.5 text-[12px] text-muted-foreground">
							{m.speakerCandidates()}: {[entry?.profileName, entry?.runnerUp?.name].filter(Boolean).join(' · ')}
						</p>
					)}
				</div>
				<Button
					type="button"
					size="icon"
					variant="ghost"
					aria-label={canPlay ? (isPlaying ? m.speakerStopExcerpt() : m.speakerPlayExcerpt()) : m.speakerExcerptUnavailable()}
					title={canPlay ? (isPlaying ? m.speakerStopExcerpt() : m.speakerPlayExcerpt()) : m.speakerExcerptUnavailable()}
					disabled={!canPlay}
					className="h-8 w-8 shrink-0 rounded-full"
					onClick={isPlaying ? onStop : onPlay}>
					{isPlaying ? <Square className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 fill-current" />}
				</Button>
			</div>

			{editable && (
				<div className="mt-3 space-y-2">
					<form
						className="flex items-center gap-2"
						onSubmit={(event) => {
							event.preventDefault()
							const next = draft.trim()
							if (next) onRename(next)
						}}>
						<Input
							value={draft}
							aria-label={m.renameSpeaker()}
							placeholder={`${label} ${speaker}`}
							onChange={(event) => setDraft(event.target.value.slice(0, 64))}
							className="h-8"
						/>
						<Button type="submit" size="sm" variant="secondary" disabled={!draft.trim()}>
							{m.renameSpeaker()}
						</Button>
					</form>
					<div className="flex flex-wrap items-center gap-1.5">
						{entry?.state === 'confirm' && (
							<Button type="button" size="sm" className="h-7" onClick={onAccept}>
								{m.speakerAccept()}
							</Button>
						)}
						{entry && entry.state !== 'undetermined' && entry.state !== 'rejected' && (
							<Button type="button" size="sm" variant="outline" className="h-7" onClick={onReject}>
								{m.speakerReject()}
							</Button>
						)}
						{profiles.length > 0 && (
							<Select value={entry?.profileId ?? ''} onValueChange={onChooseProfile}>
								<SelectTrigger className="h-7 w-auto min-w-32 rounded-full text-[12px]" aria-label={m.speakerPickProfile()}>
									<SelectValue placeholder={m.speakerPickProfile()} />
								</SelectTrigger>
								<SelectContent>
									{profiles.map((profile) => (
										<SelectItem key={profile.id} value={profile.id}>
											{profile.name}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						)}
						{name?.trim() && entry?.state !== 'rejected' && (
							entry?.remembered ? (
								<span className="inline-flex h-7 items-center px-1 text-[12px] text-muted-foreground" title={m.speakerRememberInfo()}>
									{m.speakerRememberedState()}
								</span>
							) : (
								<Button
									type="button"
									size="sm"
									variant="ghost"
									className="h-7"
									title={m.speakerRememberInfo()}
									onClick={onRemember}>
									{entry?.profileId ? m.speakerRememberAdd() : m.speakerRemember()}
								</Button>
							)
						)}
						{mergeInto && onMerge && (
							<Button type="button" size="sm" variant="outline" className="h-7" title={m.speakerMergeInfo()} onClick={onMerge}>
								{m.speakerMergeInto({ name: mergeInto.name?.trim() || `${label} ${mergeInto.speaker}` })}
							</Button>
						)}
					</div>
				</div>
			)}
		</li>
	)
}

/**
 * The transcript's speaker list: every diarized voice, its proposed name and
 * confidence, the candidates behind it, and the actions that settle it.
 */
export function SpeakersPanel({
	open,
	onOpenChange,
	speakers,
	speakerNames,
	memory,
	profiles,
	editable,
	onAccept,
	onReject,
	onRename,
	onChooseProfile,
	onRemember,
	onMerge,
	createAudio,
}: SpeakersPanelProps) {
	const player = useExcerptPlayer(createAudio)
	const missingExcerpts = useMissingExcerpts(speakers.map((speaker) => memory?.[speaker]?.excerpt))
	// Two slots that matched the same profile are almost always one person diarization split in
	// two. Offer to fold the later slot into the earlier one; the merge itself stays a user action.
	const duplicateInto = new Map<number, number>()
	speakers.forEach((speaker, index) => {
		const profileId = memory?.[speaker]?.profileId
		if (!profileId) return
		const earlier = speakers.slice(0, index).find((candidate) => memory?.[candidate]?.profileId === profileId)
		if (earlier != null) duplicateInto.set(speaker, earlier)
	})

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="max-h-[80vh] max-w-lg overflow-y-auto rounded-3xl p-6">
				<DialogHeader>
					<DialogTitle>{m.speakersPanelTitle()}</DialogTitle>
					<DialogDescription>{m.speakersPanelDescription()}</DialogDescription>
				</DialogHeader>

				{speakers.length === 0 ? (
					<p className="text-sm text-muted-foreground">{m.speakerNoSpeakers()}</p>
				) : (
					<>
						{speakers.length === 1 && <p className="text-[12px] text-muted-foreground">{m.speakersSingleSpeaker()}</p>}
						<ul className="mt-2 space-y-2">
							{speakers.map((speaker) => {
								const excerpt = memory?.[speaker]?.excerpt
								const into = duplicateInto.get(speaker)
								return (
								<SpeakerRow
									key={speaker}
									speaker={speaker}
									name={speakerNames?.[speaker]}
									entry={memory?.[speaker]}
									profiles={profiles}
									editable={editable}
									playing={player.playing === speaker}
									onPlay={() => {
										if (excerpt) player.play(speaker, excerpt)
									}}
									onStop={player.stop}
									onAccept={() => onAccept(speaker)}
									onReject={() => onReject(speaker)}
									onRename={(name) => onRename(speaker, name)}
									onChooseProfile={(profileId) => onChooseProfile(speaker, profileId)}
									onRemember={() => {
										void Promise.resolve(onRemember(speaker)).then(() => toast.success(m.speakerRemembered()))
									}}
									mergeInto={into != null ? { speaker: into, name: speakerNames?.[into] } : undefined}
									onMerge={into != null && onMerge ? () => onMerge(speaker, into) : undefined}
									excerptAvailable={Boolean(excerpt && !missingExcerpts.has(excerpt))}
								/>
								)
							})}
						</ul>
						<p className="text-[11px] text-muted-foreground">{m.speakerBandsInfo()}</p>
					</>
				)}
			</DialogContent>
		</Dialog>
	)
}

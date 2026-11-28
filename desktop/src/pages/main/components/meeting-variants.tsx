import * as dialog from '@tauri-apps/plugin-dialog'
import { GitCompare, RotateCcw, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { m } from '~/paraglide/messages.js'
import { Button } from '~/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { Spinner } from '~/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { variantsWithAvailability, type TranscriptVariant } from '~/lib/meeting-store'
import { modelDisplayName } from '~/lib/model'
import { usePreferenceProvider } from '~/providers/preference'
import type { Job } from '../hooks/use-transcribe-queue'
import { useSession } from '../session'
import RerunVariantDialog from './rerun-variant-dialog'

function variantDate(iso: string) {
	const date = new Date(iso)
	if (Number.isNaN(date.getTime())) return ''
	return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

/**
 * The right pane's variant bar: pick which transcription of the meeting is shown, run the audio
 * again with another model, or compare two variants. It is absent until the job belongs to a
 * saved meeting.
 */
export default function MeetingVariantsBar({ job, onCompare }: { job: Job | null; onCompare: () => void }) {
	const { queue } = useSession()
	const preference = usePreferenceProvider()
	const [availability, setAvailability] = useState<TranscriptVariant[]>([])
	const [rerunning, setRerunning] = useState(false)

	const folder = job?.meeting?.folder
	const variants = job?.variants
	const variantKey = useMemo(() => (variants ?? []).map((variant) => `${variant.id}:${variant.file}`).join('|'), [variants])

	useEffect(() => {
		if (!folder || !variants || variants.length === 0) {
			setAvailability([])
			return
		}
		let cancelled = false
		void variantsWithAvailability(folder, variants).then((checked) => {
			if (!cancelled) setAvailability(checked)
		})
		return () => {
			cancelled = true
		}
	}, [folder, variantKey])

	if (!job?.meeting || !variants || variants.length === 0) return null

	const activeVariantId = job.activeVariantId
	const checked = availability.length > 0 ? availability : variants
	const active = checked.find((variant) => variant.id === activeVariantId) ?? checked[0]

	function label(variant: TranscriptVariant) {
		const model = variant.modelPath ? modelDisplayName(preference.modelDisplayNames, variant.modelPath) : m.selectModel()
		const when = variantDate(variant.createdAt)
		// The date is when this transcription was made, not when the meeting took place: say so,
		// otherwise switching variants reads as if the meeting's own date had changed.
		const parts = [model, variant.language, when ? m.variantTranscribedOn({ date: when }) : ''].filter(Boolean)
		return `${parts.join(' · ')}${variant.id === activeVariantId ? ` · ${m.variantActive()}` : ''}${variant.available === false ? ` · ${m.variantUnavailable()}` : ''}`
	}

	// A queued or running re-run owns this transcript: switching or deleting a variant underneath
	// it would fight the run. Every other transcript in the queue is unaffected.
	const busy = job.status === 'running' || job.status === 'queued'
	const progress = Math.max(0, Math.min(100, Math.round(job.progress)))

	return (
		<div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-background/60 px-4 py-2">
			<Tooltip>
				<TooltipTrigger asChild>
					<span tabIndex={0} className="cursor-help text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
						{m.variantSelector()}
					</span>
				</TooltipTrigger>
				<TooltipContent>{m.variantSelectorInfo()}</TooltipContent>
			</Tooltip>
			<Select
				value={active?.id}
				disabled={busy}
				onValueChange={(variantId) => {
					if (variantId !== job.activeVariantId) void queue.selectVariant(job.id, variantId)
				}}>
				<SelectTrigger aria-label={m.variantSelector()} className="h-8 w-auto min-w-48 max-w-full rounded-full text-[12px]">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{checked.map((variant) => (
						<SelectItem key={variant.id} value={variant.id} disabled={variant.available === false}>
							{label(variant)}
						</SelectItem>
					))}
				</SelectContent>
			</Select>

			{busy && (
				<span className="flex items-center gap-1.5 text-[11px] tabular-nums text-muted-foreground">
					{job.status === 'running' && <Spinner className="h-3 w-3" />}
					{job.status === 'running' ? `${m.transcribing()} ${progress}%` : m.queued()}
				</span>
			)}
			{busy && job.status === 'running' && (
				<span
					role="progressbar"
					aria-label={job.name}
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={progress}
					className="flex h-1 w-24 shrink-0 overflow-hidden rounded-full bg-muted-foreground/15">
					<span className="h-full rounded-full bg-primary/70 transition-[width] duration-300" style={{ width: `${Math.max(2, progress)}%` }} />
				</span>
			)}

			<Tooltip>
				<TooltipTrigger asChild>
					<Button variant="ghost" size="sm" className="rounded-full px-3 text-[12px] font-medium" onClick={() => setRerunning(true)} disabled={busy}>
						<RotateCcw className="h-3.5 w-3.5" />
						{m.rerunMeeting()}
					</Button>
				</TooltipTrigger>
				<TooltipContent>{m.rerunMeetingTitle()}</TooltipContent>
			</Tooltip>

			<Button
				variant="ghost"
				size="sm"
				className="rounded-full px-3 text-[12px] font-medium"
				onClick={onCompare}
				disabled={checked.filter((variant) => variant.available !== false).length < 2}>
				<GitCompare className="h-3.5 w-3.5" />
				{m.compareVariants()}
			</Button>

			<Button
				variant="ghost"
				size="iconSm"
				className="rounded-full text-muted-foreground hover:text-destructive"
				aria-label={m.deleteVariant()}
				title={m.deleteVariant()}
				disabled={!active || busy}
				onClick={async () => {
					if (!active) return
					const confirmed = await dialog.ask(m.deleteVariantBody(), { title: m.deleteVariant(), kind: 'warning' })
					if (!confirmed) return
					// A refused removal is named, never silent: the variant and its row stay as they were.
					if (!(await queue.deleteVariant(job.id, active.id))) {
						toast.error(m.deleteTranscriptionFailed({ name: job.name }), {
							description: m.deleteFailedInUse(),
							position: 'bottom-center',
						})
					}
				}}>
				<Trash2 className="h-3.5 w-3.5" />
			</Button>

			<RerunVariantDialog
				open={rerunning}
				onOpenChange={setRerunning}
				name={job.name}
				defaultLanguage={active?.language}
				onConfirm={(choices) => void queue.rerunMeeting(job.id, choices)}
			/>
		</div>
	)
}

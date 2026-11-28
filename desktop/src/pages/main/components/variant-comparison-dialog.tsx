import { useEffect, useState } from 'react'
import { m } from '~/paraglide/messages.js'
import { basename } from '~/lib/path'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { Spinner } from '~/components/ui/spinner'
import { readMeetingVariant, type MeetingTarget, type TranscriptVariant } from '~/lib/meeting-store'
import { formatTimestamp } from '~/lib/transcript'
import { alignVariants, type AlignedRow } from '~/lib/variant-comparison'
import { cn } from '~/lib/style'

function variantLabel(variant: TranscriptVariant) {
	const model = variant.modelPath ? basename(variant.modelPath) : m.selectModel()
	const date = new Date(variant.createdAt)
	const when = Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
	// Name the date as the transcription's own, so it cannot read as the meeting's date.
	return [model, variant.language, when ? m.variantTranscribedOn({ date: when }) : ''].filter(Boolean).join(' · ')
}

function Side({ segment }: { segment?: { text: string } }) {
	if (!segment) return <span className="text-muted-foreground">{m.comparisonEmpty()}</span>
	return <span className="whitespace-pre-wrap">{segment.text}</span>
}

/**
 * Two variants of one meeting, aligned by time. Read-only: nothing here writes to either record.
 */
export default function VariantComparisonDialog({
	open,
	onOpenChange,
	meeting,
	variants,
	activeVariantId,
}: {
	open: boolean
	onOpenChange: (open: boolean) => void
	meeting: MeetingTarget | undefined
	variants: TranscriptVariant[] | undefined
	activeVariantId: string | undefined
}) {
	const [leftId, setLeftId] = useState<string>('')
	const [rightId, setRightId] = useState<string>('')
	const [rows, setRows] = useState<AlignedRow[]>([])
	const [loading, setLoading] = useState(false)

	const candidates = variants ?? []

	useEffect(() => {
		if (!open || !meeting || candidates.length < 2) return
		const active = candidates.find((variant) => variant.id === activeVariantId) ?? candidates[candidates.length - 1]!
		const other = [...candidates].reverse().find((variant) => variant.id !== active.id) ?? candidates[0]!
		setLeftId(other.id)
		setRightId(active.id)
	}, [open, meeting?.folder, candidates.length, activeVariantId])

	useEffect(() => {
		if (!open || !meeting || !leftId || !rightId) {
			setRows([])
			return
		}
		const left = candidates.find((variant) => variant.id === leftId)
		const right = candidates.find((variant) => variant.id === rightId)
		if (!left || !right) return
		let cancelled = false
		setLoading(true)
		void Promise.all([readMeetingVariant(meeting.folder, left), readMeetingVariant(meeting.folder, right)])
			.then(([leftRecord, rightRecord]) => {
				if (cancelled) return
				setRows(leftRecord && rightRecord ? alignVariants(leftRecord.segments, rightRecord.segments) : [])
			})
			.finally(() => {
				if (!cancelled) setLoading(false)
			})
		return () => {
			cancelled = true
		}
	}, [open, meeting?.folder, leftId, rightId, candidates.length])

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="flex max-h-[85vh] max-w-5xl flex-col rounded-3xl p-6">
				<DialogHeader>
					<DialogTitle>{m.comparisonTitle()}</DialogTitle>
					<DialogDescription>{m.comparisonDiffLegend()}</DialogDescription>
				</DialogHeader>

				<div className="flex flex-wrap items-center gap-2 py-2">
					<div className="min-w-0 flex-1">
						<Select value={leftId} onValueChange={setLeftId}>
							<SelectTrigger aria-label={m.variantSelector()} className="h-8 rounded-full text-[12px]">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{candidates.map((variant) => (
									<SelectItem key={variant.id} value={variant.id} disabled={variant.available === false}>
										{variantLabel(variant)}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
					<span className="text-xs text-muted-foreground">{m.compareVariants()}</span>
					<div className="min-w-0 flex-1">
						<Select value={rightId} onValueChange={setRightId}>
							<SelectTrigger aria-label={m.variantSelector()} className="h-8 rounded-full text-[12px]">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{candidates.map((variant) => (
									<SelectItem key={variant.id} value={variant.id} disabled={variant.available === false}>
										{variantLabel(variant)}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
				</div>

				<div className="min-h-0 flex-1 overflow-y-auto rounded-2xl border border-border/60">
					{loading ? (
						<div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
							<Spinner className="h-4 w-4" />
							{m.variantLoading()}
						</div>
					) : rows.length === 0 ? (
						<p className="px-4 py-8 text-center text-sm text-muted-foreground">{m.comparisonEmpty()}</p>
					) : (
						<ol className="divide-y divide-border/50">
							{rows.map((row, index) => (
								<li
									key={`${row.start}-${index}`}
									className={cn('grid grid-cols-[4.5rem_1fr_1fr] gap-3 px-3 py-2 text-[13px]', row.differs && 'bg-amber-500/10')}>
									<span className="pt-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
										{formatTimestamp(row.start, false, '.', false)}
									</span>
									<div className={cn('min-w-0 break-words', row.differs && row.left && 'font-medium')}>
										<Side segment={row.left} />
									</div>
									<div className={cn('min-w-0 break-words', row.differs && row.right && 'font-medium')}>
										<Side segment={row.right} />
									</div>
								</li>
							))}
						</ol>
					)}
				</div>
			</DialogContent>
		</Dialog>
	)
}

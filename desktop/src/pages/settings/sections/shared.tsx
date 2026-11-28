import type { ComponentProps, ReactNode } from 'react'
import { Info } from 'lucide-react'
import { m } from '~/paraglide/messages.js'
import { cn } from '~/lib/style'
import { Button } from '~/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import type { viewModel } from '../view-model'

export type SettingsViewModel = ReturnType<typeof viewModel>

/** Shared control sizing for compact row controls (selects / inputs). */
export const rowControlClass = 'h-9 rounded-lg'

/**
 * A settings group: optional heading + one bordered container whose rows are
 * separated by hairline borders.
 */
export function SettingsGroup({
	title,
	description,
	children,
	className,
	sticky,
	tone = 'card',
}: {
	title?: ReactNode
	description?: ReactNode
	children: ReactNode
	className?: string
	/** Keep the header visible while a long catalog scrolls under it. */
	sticky?: boolean
	/** `plain` drops the card fill and rounds further, for the long model catalogs. */
	tone?: 'card' | 'plain'
}) {
	return (
		<section className="space-y-2">
			{(title || description) && (
				<div className={cn('space-y-0.5 px-1', sticky && 'sticky top-0 z-10 bg-background/95 py-1 backdrop-blur')}>
					{title && <h3 className="text-[13px] font-medium text-foreground">{title}</h3>}
					{description && <p className="text-xs text-muted-foreground">{description}</p>}
				</div>
			)}
			<div
				className={cn(
					'divide-y divide-border/45 overflow-hidden border',
					tone === 'card' ? 'rounded-xl border-border/60 bg-card' : 'rounded-2xl border-0 bg-transparent',
					className,
				)}>
				{children}
			</div>
		</section>
	)
}

/**
 * Label + short visible hint, used on the left side of every row. The longer `description` lives
 * behind the info icon as a tooltip. `help` is off inside `ActionRow`: its help trigger is a
 * button, and a button cannot live inside the row's own button, so a `description` given there
 * stays visible below the hint — nothing is only reachable by hover.
 */
function RowLabel({
	label,
	hint,
	description,
	clamp = true,
	help = true,
}: {
	label: ReactNode
	/** Short visible description under the label. */
	hint?: ReactNode
	/** Longer explanation behind the info icon. */
	description?: ReactNode
	clamp?: boolean
	help?: boolean
}) {
	return (
		<div className="min-w-0 space-y-0.5">
			<div className="flex items-center gap-1.5 text-sm text-foreground">
				<span className="min-w-0">{label}</span>
				{help && description && (
					<Tooltip>
						<TooltipTrigger asChild>
							<button
								type="button"
								aria-label={m.parameterHelp()}
								className="flex h-4 w-4 shrink-0 cursor-help items-center justify-center rounded-full text-muted-foreground/70 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70">
								<Info className="h-3.5 w-3.5" />
							</button>
						</TooltipTrigger>
						<TooltipContent className="max-w-xs">{description}</TooltipContent>
					</Tooltip>
				)}
			</div>
			{hint && <p className={cn('text-xs text-muted-foreground', clamp && 'line-clamp-1')}>{hint}</p>}
			{!help && description && <p className="text-xs text-muted-foreground">{description}</p>}
		</div>
	)
}

/** A single row: label (+ short hint, longer explanation behind the info icon) on the left, the control on the right. */
export function SettingsRow({
	label,
	hint,
	description,
	children,
	className,
	clampHint = true,
	valueClassName,
}: {
	label: ReactNode
	/** Short visible description under the label. */
	hint?: ReactNode
	/** Longer explanation behind the info icon. */
	description?: ReactNode
	children?: ReactNode
	className?: string
	clampHint?: boolean
	/** Overrides the value container's sizing, e.g. to let long text shrink and wrap. */
	valueClassName?: string
}) {
	return (
		<div className={cn('flex min-h-[52px] items-center justify-between gap-4 px-4 py-2.5', className)}>
			<RowLabel label={label} hint={hint} description={description} clamp={clampHint} />
			{children && <div className={cn('flex shrink-0 items-center gap-1.5', valueClassName)}>{children}</div>}
		</div>
	)
}

/** A stacked row: label (+ short hint, longer explanation behind the info icon) on top, a full-width control below. */
export function SettingsField({
	label,
	hint,
	description,
	children,
	footer,
	className,
}: {
	label?: ReactNode
	/** Short visible description under the label. */
	hint?: ReactNode
	/** Longer explanation behind the info icon. */
	description?: ReactNode
	children: ReactNode
	footer?: ReactNode
	className?: string
}) {
	return (
		<div className={cn('space-y-2 px-4 py-3', className)}>
			{(label || hint || description) && <RowLabel label={label} hint={hint} description={description} clamp={false} />}
			{children}
			{footer && <div className="text-end text-xs text-muted-foreground">{footer}</div>}
		</div>
	)
}

/** A quiet note inside a group (e.g. "supports up to 4 speakers"). */
export function SettingsNote({ children }: { children: ReactNode }) {
	return <p className="px-4 py-2.5 text-xs text-muted-foreground">{children}</p>
}

/** Whole-row clickable action: label on the left, small muted icon on the right. */
export function ActionRow({
	label,
	hint,
	description,
	icon,
	onClick,
	destructive,
	disabled,
	className,
	activateOnClick,
}: {
	label: ReactNode
	/** Short visible description under the label. */
	hint?: ReactNode
	/** Longer explanation; rendered visibly below the hint, since a button cannot host the tooltip trigger. */
	description?: ReactNode
	icon?: ReactNode
	onClick?: () => void
	destructive?: boolean
	disabled?: boolean
	className?: string
	/** Use the click event instead of mousedown (for actions that open dialogs). */
	activateOnClick?: boolean
}) {
	return (
		<button
			type="button"
			disabled={disabled}
			onMouseDown={activateOnClick ? undefined : onClick}
			onClick={activateOnClick ? onClick : undefined}
			className={cn(
				'flex min-h-[52px] w-full cursor-pointer items-center justify-between gap-4 px-4 py-2.5 text-start transition-colors',
				destructive ? 'text-destructive hover:bg-destructive/10' : 'hover:bg-accent/45',
				'disabled:pointer-events-none disabled:opacity-50',
				className,
			)}>
			<RowLabel label={<span className="text-sm">{label}</span>} hint={hint} description={description} clamp={false} help={false} />
			{icon && <span className={cn('shrink-0', destructive ? 'text-destructive' : 'text-muted-foreground')}>{icon}</span>}
		</button>
	)
}

/** Small ghost icon button with a tooltip — for inline row actions. */
export function IconAction({
	label,
	icon,
	onClick,
	disabled,
	className,
	...props
}: {
	label: string
	icon: ReactNode
	onClick?: () => void
	disabled?: boolean
	className?: string
} & Omit<ComponentProps<typeof Button>, 'children' | 'onClick'>) {
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					type="button"
					variant="ghost"
					size="iconSm"
					aria-label={label}
					disabled={disabled}
					onClick={onClick}
					className={cn('h-9 w-9 rounded-lg text-muted-foreground hover:text-foreground', className)}
					{...props}>
					{icon}
				</Button>
			</TooltipTrigger>
			<TooltipContent side="top">{label}</TooltipContent>
		</Tooltip>
	)
}

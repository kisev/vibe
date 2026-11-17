import { Check, ChevronDown, EyeOff } from 'lucide-react'
import { m } from '~/paraglide/messages.js'
import { AudioDevice } from '~/lib/audio'
import { deviceMenuEntries } from '~/lib/device-selection'
import { cn } from '~/lib/style'
import { Label } from '~/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '~/components/ui/popover'

interface AudioDeviceInputProps {
	type: 'output' | 'input'
	devices: AudioDevice[]
	/** Every selected device of this direction. */
	selected: AudioDevice[]
	onChange: (devices: AudioDevice[]) => void
	/** Pinned devices that are absent right now; shown as flagged, never as "none". */
	unavailableNames?: string[]
	/** Devices the user excluded from this picker's list. */
	hiddenNames?: string[]
	onHide?: (device: AudioDevice) => void
	onRestore?: (name: string) => void
	/** Called when the dropdown opens, so the caller can refresh the device snapshot. */
	onOpen?: () => void
}

/** The trigger's contract: every selected name, or the absent pin, or "None". */
function triggerLabel(selected: AudioDevice[], unavailableNames: string[]) {
	if (selected.length === 1) return selected[0].name
	if (selected.length > 1) return m.devicesSelected({ count: String(selected.length) })
	if (unavailableNames.length > 0) return m.deviceUnavailable({ name: unavailableNames[0] })
	return m.noRecord()
}

/**
 * Multi-select device picker: one row per device, a check mark when it is captured. A popover
 * rather than a Select because the set is additive — choosing a second microphone must not
 * replace the first, and the open list has to stay open across toggles.
 */
export default function AudioDeviceInput({
	type,
	devices,
	selected,
	onChange,
	unavailableNames = [],
	hiddenNames = [],
	onHide,
	onRestore,
	onOpen,
}: AudioDeviceInputProps) {
	const entries = deviceMenuEntries(devices, type, hiddenNames, unavailableNames)
	const selectedNames = new Set(selected.map((device) => device.name))
	const hasHidden = entries.some((entry) => entry.kind === 'hidden')
	const label = triggerLabel(selected, unavailableNames)

	function toggle(device: AudioDevice) {
		onChange(selectedNames.has(device.name) ? selected.filter((candidate) => candidate.name !== device.name) : [...selected, device])
	}

	return (
		<div className="w-full space-y-2.5">
			<Label>{type === 'input' ? m.microphone() : m.speakers()}</Label>
			<Popover
				onOpenChange={(open) => {
					if (open) onOpen?.()
				}}>
				<PopoverTrigger asChild>
					<button
						type="button"
						role="combobox"
						aria-label={type === 'input' ? m.microphone() : m.speakers()}
						className={cn(
							'flex h-10 w-full items-center justify-between gap-2 rounded-xl border border-input bg-background px-3 text-sm',
							'hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/80',
						)}>
						<span className="truncate text-start">{label}</span>
						<ChevronDown className="h-4 w-4 shrink-0 opacity-60" />
					</button>
				</PopoverTrigger>
				<PopoverContent align="start" sideOffset={4} className="w-[--radix-popover-trigger-width] space-y-1 p-1.5">
					<button
						type="button"
						role="option"
						aria-selected={selected.length === 0 && unavailableNames.length === 0}
						onClick={() => onChange([])}
						className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-start text-sm hover:bg-accent/60">
						<span className="flex h-4 w-4 items-center justify-center">
							{selected.length === 0 && unavailableNames.length === 0 && <Check className="h-4 w-4" />}
						</span>
						{m.noRecord()}
					</button>
					{unavailableNames.map((name) => (
						<div key={`unavailable:${name}`} className="flex items-center gap-2 rounded-md px-2.5 py-2 text-sm opacity-60">
							<span className="h-4 w-4" />
							<span className="truncate">{m.deviceUnavailable({ name })}</span>
						</div>
					))}
					{entries
						.filter((entry) => entry.kind === 'device')
						.map((entry) => {
							const device = entry.device!
							const checked = selectedNames.has(device.name)
							const unavailable = entry.loopbackUnavailable === true
							return (
								<div key={entry.value} className="flex items-center gap-1 rounded-md hover:bg-accent/60">
									<button
										type="button"
										role="checkbox"
										aria-checked={checked}
										aria-label={unavailable ? m.loopbackUnavailable({ name: device.name }) : device.name}
										disabled={unavailable}
										onClick={() => toggle(device)}
										className={cn('flex min-w-0 flex-1 items-center gap-2 px-2.5 py-2 text-start text-sm', unavailable && 'cursor-not-allowed opacity-50')}>
										<span className="flex h-4 w-4 shrink-0 items-center justify-center">
											{checked && <Check className="h-4 w-4" />}
										</span>
										<span className="truncate">{device.name}</span>
										{unavailable && <span className="ms-auto shrink-0 text-[11px] text-muted-foreground">{m.noLoopback()}</span>}
									</button>
									{onHide && (
										<button
											type="button"
											aria-label={m.hideDevice({ name: device.name })}
											onClick={(event) => {
												event.stopPropagation()
												onHide(device)
											}}
											className="me-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground">
											<EyeOff className="h-3.5 w-3.5" />
										</button>
									)}
								</div>
							)
						})}
					{hasHidden && onRestore && (
						<div className="space-y-1 border-t border-border/60 pt-1">
							<p className="px-2.5 pt-1 text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">{m.hiddenDevices()}</p>
							{entries
								.filter((entry) => entry.kind === 'hidden')
								.map((entry) => (
									<button
										key={entry.value}
										type="button"
										onClick={() => onRestore(entry.label)}
										className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-start text-sm text-muted-foreground hover:bg-accent/60">
										<span className="h-4 w-4" />
										<span className="truncate">{entry.label}</span>
									</button>
								))}
						</div>
					)}
				</PopoverContent>
			</Popover>
		</div>
	)
}

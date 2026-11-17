// Per-device level meters for the recording screen. The Rust recorder emits one `record_level`
// event per capture stream, tagged with the device's name; this hook keeps a meter per selected
// device so a wrong or dead microphone is visible before and during the run.
import { listen } from '@tauri-apps/api/event'
import { useEffect, useState } from 'react'
import { m } from '~/paraglide/messages.js'
import { cn } from '~/lib/style'

export const RECORD_LEVEL_EVENT = 'record_level'

/** No event for this long means the stream stopped — let the meter fall back to zero. */
const LEVEL_STALE_MS = 260
const METER_TICK_MS = 60
/** A device below this level for the delay counts as silent, like the aggregate meters. */
const SILENCE_LEVEL = 0.03
const SILENCE_DELAY_MS = 1000

interface RecordLevelPayload {
	device?: 'microphone' | 'system'
	deviceName?: string
	level?: number
}

export interface DeviceFeedback {
	level: number
	silent: boolean
}

/**
 * A live level per device name. Unknown updates are ignored, a dead stream decays instead of
 * freezing mid-bar, and silence is measured per device — one live microphone must not hide a dead
 * second one. The list of names is the rendering key: devices are never added here.
 */
export function useDeviceLevels(active: boolean, names: string[]): Record<string, DeviceFeedback> {
	const key = names.join('\u0000')
	const [levels, setLevels] = useState<Record<string, DeviceFeedback>>({})

	useEffect(() => {
		const watched = key ? key.split('\u0000') : []
		const empty = Object.fromEntries(watched.map((name) => [name, { level: 0, silent: false }]))
		setLevels(empty)
		if (!active || watched.length === 0) return

		const now0 = Date.now()
		const target: Record<string, number> = Object.fromEntries(watched.map((name) => [name, 0]))
		const lastEvent: Record<string, number> = Object.fromEntries(watched.map((name) => [name, now0]))
		const lastSound: Record<string, number> = Object.fromEntries(watched.map((name) => [name, now0]))

		const unlisten = listen<RecordLevelPayload>(RECORD_LEVEL_EVENT, ({ payload }) => {
			const name = payload?.deviceName
			if (!name || !(name in target)) return
			const value = typeof payload.level === 'number' && Number.isFinite(payload.level) ? Math.min(Math.max(payload.level, 0), 1) : 0
			target[name] = value
			lastEvent[name] = Date.now()
			if (value > SILENCE_LEVEL) lastSound[name] = Date.now()
		})

		const timer = window.setInterval(() => {
			const now = Date.now()
			setLevels((previous) => {
				let changed = false
				const next = { ...previous }
				for (const name of watched) {
					// A device that vanished emits nothing at all.
					if (now - lastEvent[name] > LEVEL_STALE_MS) target[name] *= 0.6
					const goal = target[name]
					const current = previous[name]?.level ?? 0
					// Fast attack, slower release, like the aggregate meters.
					const eased = current + (goal - current) * (goal > current ? 0.7 : 0.3)
					const level = Math.abs(eased - goal) < 0.004 ? goal : eased
					const silent = now - lastSound[name] >= SILENCE_DELAY_MS
					if (level !== current || silent !== previous[name]?.silent) {
						next[name] = { level, silent }
						changed = true
					}
				}
				return changed ? next : previous
			})
		}, METER_TICK_MS)

		return () => {
			window.clearInterval(timer)
			unlisten.then((fn) => fn())
		}
	}, [active, key])

	return levels
}

/** One labelled device row with its own meter; used on the recording screen. */
export function DeviceLevel({
	name,
	role,
	level,
	silent,
}: {
	name: string
	role?: 'microphone' | 'system'
	level: number
	silent: boolean
}) {
	const percent = Math.round(level * 100)
	return (
		<div className="min-w-0 space-y-1">
			<div className="flex min-w-0 items-baseline justify-between gap-2">
				{role && (
					<span className="shrink-0 text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
						{role === 'microphone' ? m.microphone() : m.systemAudio()}
					</span>
				)}
				<span className="min-w-0 flex-1 truncate text-xs text-foreground/80">{name}</span>
				{silent && (
					<span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
						{m.recordingSilent()}
					</span>
				)}
				<span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">{percent}%</span>
			</div>
			<div
				role="meter"
				aria-label={name}
				aria-valuemin={0}
				aria-valuemax={100}
				aria-valuenow={percent}
				className={cn('h-1.5 w-full overflow-hidden rounded-full bg-muted', silent && 'opacity-50')}>
				<div className="h-full rounded-full bg-foreground transition-[width] duration-75 ease-out" style={{ width: `${Math.max(percent, 2)}%` }} />
			</div>
		</div>
	)
}

export interface DeviceRow {
	name: string
	role?: 'microphone' | 'system'
}

/** The single device list: role label, name, silence badge and meter, one row per device. */
export function RecordingDeviceLevels({
	active,
	names = [],
	devices,
	className,
}: {
	active: boolean
	names?: string[]
	devices?: DeviceRow[]
	className?: string
}) {
	const rows: DeviceRow[] = devices && devices.length > 0 ? devices : names.map((name) => ({ name }))
	const feedback = useDeviceLevels(active, rows.map((row) => row.name))
	if (rows.length === 0) return null
	return (
		<div className={cn('grid w-full gap-2.5', className)}>
			{rows.map((row) => (
				<DeviceLevel
					key={row.name}
					name={row.name}
					role={row.role}
					level={feedback[row.name]?.level ?? 0}
					silent={feedback[row.name]?.silent ?? false}
				/>
			))}
		</div>
	)
}

// The running recording's entry point, shown above whatever the main pane is doing. A
// transcription, a transcript, the settings view — none of them unmount the recorder, and this
// banner guarantees the status (elapsed time, stop) is never more than one click away.
import { Mic, Square } from 'lucide-react'
import { buttonVariants } from '~/components/ui/button'
import { formatElapsed, useElapsedSeconds } from '~/components/recording-feedback'
import { m } from '~/paraglide/messages.js'
import { useSession } from '../session'

export default function RecordingBanner() {
	const { recording, recordingView, openRecording } = useSession()
	const elapsed = useElapsedSeconds(recording.isRecording ? recording.startedAt : null)

	if (!recording.isRecording || recordingView) return null
	const names =
		recording.recordingDevices.length > 0
			? recording.recordingDevices.map((device) => device.name)
			: recording.selectedDevices.map((device) => device.name)

	return (
		<div
			role="status"
			aria-label={m.recordingInProgress()}
			className="flex w-full shrink-0 items-center gap-3 border-b border-destructive/30 bg-destructive/10 px-4 py-2">
			<span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-destructive" aria-hidden />
			<span role="timer" aria-label={m.recordingTime()} className="font-mono text-sm font-medium tabular-nums">
				{formatElapsed(elapsed)}
			</span>
			<div className="min-w-0 flex-1">
				<p className="truncate text-[12px] font-medium text-foreground">{m.recordingInProgress()}</p>
				<p className="truncate text-[11px] text-muted-foreground">
					{names.length > 0 ? names.join(' · ') : m.noRecord()} · {m.recordingTrackCount({ count: String(names.length) })}
				</p>
			</div>
			<button type="button" onClick={openRecording} className={buttonVariants({ variant: 'outline', size: 'sm', className: 'h-8 rounded-full' })}>
				<Mic className="h-3.5 w-3.5" />
				{m.returnToRecording()}
			</button>
			<button
				type="button"
				onClick={() => void recording.stopRecord()}
				className={buttonVariants({ variant: 'secondary', size: 'sm', className: 'h-8 rounded-full' })}>
				<Square className="h-3 w-3 fill-current" />
				{m.stopRecording()}
			</button>
		</div>
	)
}

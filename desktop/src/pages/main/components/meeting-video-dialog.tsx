import { convertFileSrc } from '@tauri-apps/api/core'
import * as fs from '@tauri-apps/plugin-fs'
import { Film, Loader2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { m } from '~/paraglide/messages.js'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '~/components/ui/dialog'

/**
 * The meeting's recorded video, played in the app. The file lives beside the meeting's audio; the
 * asset protocol only serves it when it still exists, so a moved or deleted file gets an explicit
 * state instead of a broken player.
 */
export default function MeetingVideoDialog({
	open,
	onOpenChange,
	videoPath,
}: {
	open: boolean
	onOpenChange: (open: boolean) => void
	videoPath: string | null
}) {
	const [status, setStatus] = useState<'checking' | 'ready' | 'missing'>('checking')

	useEffect(() => {
		if (!open) return
		if (!videoPath) {
			setStatus('missing')
			return
		}
		let cancelled = false
		setStatus('checking')
		void fs
			.exists(videoPath)
			.then((exists) => {
				if (!cancelled) setStatus(exists ? 'ready' : 'missing')
			})
			.catch(() => {
				if (!cancelled) setStatus('missing')
			})
		return () => {
			cancelled = true
		}
	}, [open, videoPath])

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="max-w-4xl rounded-3xl p-6">
				<DialogHeader>
					<DialogTitle className="text-lg font-semibold">{m.videoPlayerTitle()}</DialogTitle>
				</DialogHeader>
				{status === 'checking' && (
					<div className="flex aspect-video items-center justify-center rounded-2xl bg-muted/50">
						<Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
					</div>
				)}
				{status === 'missing' && (
					<div className="flex aspect-video flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-border bg-muted/30 px-6 text-center">
						<Film className="h-8 w-8 text-muted-foreground" strokeWidth={1.5} />
						<p className="max-w-sm text-sm text-muted-foreground">{m.videoFileMissing()}</p>
					</div>
				)}
				{status === 'ready' && videoPath && (
					<video
						className="aspect-video w-full rounded-2xl bg-black"
						src={convertFileSrc(videoPath)}
						controls
						autoPlay
						preload="metadata"
					/>
				)}
			</DialogContent>
		</Dialog>
	)
}

import { convertFileSrc } from '@tauri-apps/api/core'
import * as fs from '@tauri-apps/plugin-fs'
import { Film, Loader2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { m } from '~/paraglide/messages.js'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { usePlaybackRelease } from '~/lib/playback-release'

/**
 * The meeting's recorded video, played in the app. The file lives beside the meeting's audio; the
 * asset protocol only serves it when it still exists, so a moved or deleted file gets an explicit
 * state instead of a broken player. Deleting the meeting releases the element's file hold through
 * the same playback-release event the player bar and the excerpts obey.
 */
export default function MeetingVideoDialog({
	open,
	onOpenChange,
	videoPath,
	meetingFolder,
}: {
	open: boolean
	onOpenChange: (open: boolean) => void
	videoPath: string | null
	/** The meeting the video belongs to; the parent toolbar already knows it. */
	meetingFolder: string | null
}) {
	const [status, setStatus] = useState<'checking' | 'ready' | 'missing'>('checking')
	const videoRef = useRef<HTMLVideoElement>(null)

	usePlaybackRelease(meetingFolder, () => {
		if (!videoPath) return
		const video = videoRef.current
		if (video) {
			video.pause()
			video.removeAttribute('src')
			video.load()
		}
		// The dialog closes instead of re-attaching: the release runs while the removal is still
		// in flight, and a fresh <video> would re-acquire the very handle the event just dropped.
		// When the meeting survives a failed removal, reopening the video revalidates it — the
		// existence check below runs on every open.
		onOpenChange(false)
	})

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
						ref={videoRef}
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

import { useEffect, useRef } from 'react'
import { PLAYBACK_RELEASE_EVENT } from './transcripts-store'

/**
 * Run `onRelease` when the app asks this window to let go of one meeting's files — deleting a
 * meeting releases every playback surface that holds its folder open. One subscription for the
 * player bar, the speaker excerpts and the video dialog: the event cast, the folder match and
 * the listener lifecycle live here, so the three surfaces cannot drift apart.
 */
export function usePlaybackRelease(meetingFolder: string | null | undefined, onRelease: () => void) {
	const releaseRef = useRef(onRelease)
	releaseRef.current = onRelease
	useEffect(() => {
		if (!meetingFolder) return
		const listener = (event: Event) => {
			const folder = (event as CustomEvent<{ folder?: string }>).detail?.folder
			if (!folder || folder !== meetingFolder) return
			releaseRef.current()
		}
		window.addEventListener(PLAYBACK_RELEASE_EVENT, listener)
		return () => window.removeEventListener(PLAYBACK_RELEASE_EVENT, listener)
	}, [meetingFolder])
}

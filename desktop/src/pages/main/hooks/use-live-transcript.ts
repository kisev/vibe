import { invoke } from '@tauri-apps/api/core'
import { useEffect, useRef, useState } from 'react'
import { EMPTY_LIVE_TRANSCRIPT_STATE, LiveTranscript, type LiveTranscriptState, type LiveWindowResponse } from '~/lib/live-transcript'
import { usePreferenceProvider } from '~/providers/preference'

/**
 * Drives the live transcript of one recording session. The Rust poll reads the tracks the
 * recorder is writing, so this hook never captures audio a second time; it only asks for the
 * newest window and keeps the committed text.
 *
 * One instance per session: a new `sessionKey` (or a new streaming model) starts a fresh
 * transcript, and a false `active` stops the cadence without touching the final transcript path.
 */
export function useLiveTranscript(active: boolean, sessionKey: string | null, modelPath: string | null): LiveTranscriptState {
	const preference = usePreferenceProvider()
	const preferenceRef = useRef(preference)
	useEffect(() => {
		preferenceRef.current = preference
	}, [preference])
	const [state, setState] = useState<LiveTranscriptState>(EMPTY_LIVE_TRANSCRIPT_STATE)

	useEffect(() => {
		if (!active || !sessionKey || !modelPath) {
			setState(EMPTY_LIVE_TRANSCRIPT_STATE)
			return
		}
		const transcript = new LiveTranscript({
			request: ({ windowSeconds, language }) =>
				invoke<LiveWindowResponse>('transcribe_live_window', {
					request: {
						modelPath,
						windowSeconds,
						language,
						gpuDevice: preferenceRef.current.gpuDevice,
						noGpu: preferenceRef.current.noGpu,
						unloadTimeoutMinutes: preferenceRef.current.unloadTimeoutMinutes,
					},
				}),
			language: preferenceRef.current.modelOptions.lang,
			onChange: setState,
		})
		transcript.begin()
		return () => transcript.stop()
	}, [active, sessionKey, modelPath])

	return state
}

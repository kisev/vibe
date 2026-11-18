import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { useEffect, useMemo, useRef, useState } from 'react'
import { appLanguageName } from '~/lib/ai'
import { assistantSetupIssue, type AssistantSettings } from '~/lib/ai/config'
import { assistantProviderInfo, createAssistantProvider } from '~/lib/assistant-providers'
import { EMPTY_ASSISTANT_STATE, LiveAssistant, type LiveAssistantState } from '~/lib/live-assistant'
import type { LiveTranscriptState } from '~/lib/live-transcript'
import type { StreamingModelState } from '~/lib/streaming-model'
import { useStreamingModel } from '~/lib/streaming-model'
import type { Segment } from '~/lib/transcript'
import { usePreferenceProvider } from '~/providers/preference'
import { useLiveTranscript } from './use-live-transcript'

export interface LiveAssistantView {
	state: LiveAssistantState
	settings: AssistantSettings
	/** Name shown in the panel; present even before the connection is fully configured. */
	providerName: string
	issue: ReturnType<typeof assistantSetupIssue>
	/** The streaming speech model the live loop needs while a recording runs. */
	liveModel: StreamingModelState
	liveTranscript: LiveTranscriptState
}

/**
 * Owns one live session for the running recording/transcription.
 *
 * During a recording the committed live transcript is the input; after the stop, the same
 * `new_segment` events the transcript preview renders keep the panel fed. Both are one source of
 * truth, never a second capture path. Hints are never written to the store, so nothing persists
 * but the settings and the preference.
 *
 * The connection is shared with summaries and questions; only the assistant's behaviour is read
 * from `ai.assistant`, and the live loop needs a streaming model of its own.
 */
export function useLiveAssistant(
	active: boolean,
	sessionKey: string | null,
	meetingName?: string | null,
	/** A queued transcription holds the sidecar on its own model; live waits instead of reloading. */
	livePaused = false,
): LiveAssistantView {
	const preference = usePreferenceProvider()
	const connection = preference.ai.connection
	const settings = preference.ai.assistant
	const issue = assistantSetupIssue(connection)
	const provider = useMemo(
		() => (settings.enabled ? createAssistantProvider(connection, settings.timeoutSeconds) : null),
		[connection, settings.enabled, settings.timeoutSeconds],
	)
	const info = assistantProviderInfo(connection)
	const [state, setState] = useState<LiveAssistantState>(EMPTY_ASSISTANT_STATE)
	const streaming = useStreamingModel()
	const streamingModel = streaming.state.status === 'ready' ? streaming.state : null
	const streamingModelPath = streamingModel?.path ?? null
	// A recording session is the only place live text replaces the post-stop segments.
	const recording = active && (sessionKey?.startsWith('record:') ?? false)
	const live = useLiveTranscript(
		active && recording && settings.enabled && streamingModelPath !== null && !livePaused,
		sessionKey,
		streamingModelPath,
	)
	const assistantRef = useRef<LiveAssistant | null>(null)
	const pushedRef = useRef(0)

	useEffect(() => {
		if (!active || !sessionKey || !settings.enabled || !provider) {
			setState(EMPTY_ASSISTANT_STATE)
			return
		}
		// Without the streaming model the live assistant stays off; the panel explains why.
		if (recording && !streamingModelPath) {
			setState(EMPTY_ASSISTANT_STATE)
			return
		}
		const assistant = new LiveAssistant({
			provider,
			language: appLanguageName(),
			meeting: meetingName ? { title: meetingName } : null,
			maxRequests: settings.maxRequests,
			onChange: setState,
		})
		assistantRef.current = assistant
		pushedRef.current = 0
		assistant.begin()
		let unlisten: UnlistenFn | null = null
		let disposed = false
		if (!recording) {
			void listen<Segment>('new_segment', ({ payload }) => assistant.push(payload)).then((stop) => {
				if (disposed) stop()
				else unlisten = stop
				// Everything that arrived before the listener was attached still belongs to this session.
				if (!active) unlisten?.()
			})
		}
		return () => {
			disposed = true
			unlisten?.()
			assistant.stop()
			if (assistantRef.current === assistant) assistantRef.current = null
		}
	}, [active, sessionKey, provider, settings.enabled, settings.maxRequests, recording, streamingModelPath, meetingName])

	// Committed live text is pushed once per utterance id; a re-render never repeats a line.
	useEffect(() => {
		if (!recording) return
		for (const utterance of live.utterances) {
			if (utterance.id <= pushedRef.current) continue
			pushedRef.current = utterance.id
			assistantRef.current?.push({
				// Segment times are hundredths of a second, the same clock `new_segment` uses.
				start: Math.round(utterance.start * 100),
				stop: Math.round(utterance.stop * 100),
				text: utterance.text,
			})
		}
	}, [recording, live.utterances])

	return {
		state,
		settings,
		providerName: info.name,
		issue,
		liveModel: streaming.state,
		liveTranscript: live,
	}
}

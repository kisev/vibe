import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { useEffect, useMemo, useState } from 'react'
import { appLanguageName } from '~/lib/ai'
import { assistantSetupIssue, type AssistantSettings } from '~/lib/ai/config'
import { assistantProviderInfo, createAssistantProvider } from '~/lib/assistant-providers'
import { EMPTY_ASSISTANT_STATE, LiveAssistant, type LiveAssistantState } from '~/lib/live-assistant'
import type { Segment } from '~/lib/transcript'
import { usePreferenceProvider } from '~/providers/preference'

export interface LiveAssistantView {
	state: LiveAssistantState
	settings: AssistantSettings
	/** Name shown in the panel; present even before the connection is fully configured. */
	providerName: string
	issue: ReturnType<typeof assistantSetupIssue>
}

/**
 * Owns one live session for the running recording/transcription. Segments are the same
 * `new_segment` events the transcript preview renders: one ASR pass, no second capture path.
 * Hints are never written to the store, so nothing persists but the settings and the preference.
 *
 * The connection is shared with summaries and questions; only the assistant's behaviour is read
 * from `ai.assistant`.
 */
export function useLiveAssistant(active: boolean, sessionKey: string | null): LiveAssistantView {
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

	useEffect(() => {
		if (!active || !sessionKey || !settings.enabled) {
			setState(EMPTY_ASSISTANT_STATE)
			return
		}
		if (!provider) {
			setState(EMPTY_ASSISTANT_STATE)
			return
		}
		const assistant = new LiveAssistant({
			provider,
			language: appLanguageName(),
			maxRequests: settings.maxRequests,
			onChange: setState,
		})
		assistant.begin()
		let unlisten: UnlistenFn | null = null
		void listen<Segment>('new_segment', ({ payload }) => assistant.push(payload)).then((stop) => {
			unlisten = stop
			// Everything that arrived before the listener was attached still belongs to this session.
			if (!active) unlisten?.()
		})
		return () => {
			unlisten?.()
			assistant.stop()
		}
	}, [active, sessionKey, provider, settings.enabled, settings.maxRequests])

	return { state, settings, providerName: info.name, issue }
}

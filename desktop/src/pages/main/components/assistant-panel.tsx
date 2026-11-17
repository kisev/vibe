import { ChevronDown, ChevronUp, Settings2, Sparkles } from 'lucide-react'
import { useState } from 'react'
import { m } from '~/paraglide/messages.js'
import { openSettingsSection } from '~/lib/app'
import type { AssistantSetupIssue } from '~/lib/ai/config'
import { Button } from '~/components/ui/button'
import { Spinner } from '~/components/ui/spinner'
import { Switch } from '~/components/ui/switch'
import { type AssistantHint, type LiveAssistantState } from '~/lib/live-assistant'
import { usePreferenceProvider } from '~/providers/preference'
import { useSession } from '../session'
import { useLiveAssistant } from '../hooks/use-live-assistant'

function formatTime(ms: number): string {
	try {
		return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
	} catch {
		return ''
	}
}

function HintBlock({ hint }: { hint: AssistantHint }) {
	return (
		<div className="space-y-3">
			<div className="space-y-1">
				<p className="text-[10px] font-medium tracking-[0.08em] text-muted-foreground uppercase">{m.assistantHintTopic()}</p>
				<p className="text-[13px] leading-snug font-medium text-foreground">{hint.topic}</p>
			</div>
			<div className="space-y-1.5">
				<p className="text-[10px] font-medium tracking-[0.08em] text-muted-foreground uppercase">{m.assistantHintReply()}</p>
				<ul className="space-y-1.5">
					{hint.replies.map((reply, index) => (
						<li key={`${index}-${reply}`} className="rounded-lg border border-border/60 bg-muted/40 px-2.5 py-1.5 text-[12px] leading-snug text-foreground">
							{reply}
						</li>
					))}
				</ul>
			</div>
		</div>
	)
}

export interface AssistantPanelProps {
	enabled: boolean
	onEnabledChange: (enabled: boolean) => void
	state: LiveAssistantState
	providerName: string
	remote: boolean
	issue: AssistantSetupIssue
	recording: boolean
	microphone: boolean
	systemAudio: boolean
	sidesKnown: boolean
	open: boolean
	onOpenChange: (open: boolean) => void
	onOpenSettings: () => void
}

/** Presentational dock: every branch is a state the recording view can actually be in. */
export function AssistantPanel({
	enabled,
	onEnabledChange,
	state,
	providerName,
	remote,
	issue,
	recording,
	microphone,
	systemAudio,
	sidesKnown,
	open,
	onOpenChange,
	onOpenSettings,
}: AssistantPanelProps) {
	const issueLabel =
		issue === 'model'
			? m.assistantIssueModel()
			: issue === 'claudeKey'
				? m.assistantIssueClaudeKey()
				: issue === 'baseUrl'
					? m.assistantIssueBaseUrl()
					: issue === 'cliCommand'
						? m.assistantIssueCliCommand()
						: ''
	const hint = state.hint

	return (
		<aside
			aria-label={m.assistantPanelTitle()}
			className="pointer-events-auto absolute end-4 bottom-4 z-20 flex w-[340px] max-w-[calc(100%-2rem)] flex-col overflow-hidden rounded-xl border border-border/70 bg-card/95 shadow-xl backdrop-blur">
			<header className="flex items-center gap-2 border-b border-border/50 px-3 py-2">
				<Sparkles className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
				<span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">{m.assistantPanelTitle()}</span>
				<Switch checked={enabled} onCheckedChange={onEnabledChange} aria-label={m.assistantEnable()} />
				<button
					type="button"
					aria-label={open ? m.assistantCollapse() : m.assistantExpand()}
					onClick={() => onOpenChange(!open)}
					className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground">
					{open ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
				</button>
			</header>

			{open && (
				<div className="space-y-3 px-3 py-3">
					{!enabled ? (
						<div className="space-y-1">
							<p className="text-[13px] text-foreground">{m.assistantOff()}</p>
							<p className="text-[11px] text-muted-foreground">{m.assistantOffDetail()}</p>
						</div>
					) : issue ? (
						<div className="space-y-2">
							<p className="text-[13px] font-medium text-foreground">{m.assistantUnconfiguredTitle()}</p>
							<p className="text-[11px] text-muted-foreground">{m.assistantUnconfiguredBody({ field: issueLabel })}</p>
							<Button size="sm" variant="outline" className="h-8 rounded-lg" onClick={onOpenSettings}>
								<Settings2 className="h-3.5 w-3.5" />
								{m.assistantOpenSettings()}
							</Button>
						</div>
					) : (
						<>
							{recording && sidesKnown && !microphone && (
								<p className="rounded-lg border border-border/60 bg-muted/40 px-2.5 py-1.5 text-[11px] text-muted-foreground">
									{m.assistantMissingMicrophone()}
								</p>
							)}
							{recording && sidesKnown && !systemAudio && (
								<p className="rounded-lg border border-border/60 bg-muted/40 px-2.5 py-1.5 text-[11px] text-muted-foreground">
									{m.assistantMissingSystem()}
								</p>
							)}

							{hint ? <HintBlock hint={hint} /> : null}

							{state.status === 'loading' && (
								<p className="flex items-center gap-2 text-[11px] text-muted-foreground">
									<Spinner className="h-3 w-3" />
									{m.assistantLoading()}
								</p>
							)}
							{state.status === 'waiting' && !hint && <p className="text-[11px] text-muted-foreground">{m.assistantWaiting()}</p>}
							{state.status === 'error' && (
								<div className="space-y-1 rounded-lg border border-border/60 bg-muted/40 px-2.5 py-1.5">
									<p className="text-[11px] font-medium text-foreground">{m.assistantErrorTitle()}</p>
									<p className="text-[11px] break-words text-muted-foreground">{state.error}</p>
								</div>
							)}
							{state.requests > 0 && <p className="text-[10px] text-muted-foreground">{m.assistantRequestsUsed({ count: String(state.requests) })}</p>}
							{hint && state.refreshedAt !== null && (
								<p className="text-[10px] text-muted-foreground">
									{m.assistantUpdated({ time: formatTime(state.refreshedAt), provider: providerName })}
								</p>
							)}
						</>
					)}
				</div>
			)}

			{enabled && !issue && (
				<footer className="border-t border-border/50 px-3 py-2">
					<p className="text-[10px] leading-snug text-muted-foreground">
						{remote ? m.assistantRemoteDisclosure({ provider: providerName }) : m.assistantLocalDisclosure({ provider: providerName })}
					</p>
				</footer>
			)}
		</aside>
	)
}

/** Session-aware dock: decides whether the panel belongs on screen and keeps its own collapse state. */
export default function AssistantDock() {
	const session = useSession()
	const preference = usePreferenceProvider()
	// A recording, or the live transcription of that recording: imported files are not a meeting.
	const activeJob = session.queue.jobs.find((job) => job.id === session.queue.activeId)
	const transcribingRecording = session.queue.running && activeJob?.source === 'record'
	const active = session.recording.isRecording || transcribingRecording
	// A recording and the transcription that follows are two sessions: stopping the first aborts
	// its request even when the second starts in the same render.
	const sessionKey = session.recording.isRecording
		? `record:${session.recording.startedAt ?? 'now'}`
		: transcribingRecording && activeJob
			? `job:${activeJob.id}`
			: null
	const [open, setOpen] = useState(true)
	const live = useLiveAssistant(active, sessionKey)
	if (!active) return null

	const recording = session.recording
	const sidesKnown = recording.ownsRecording
	return (
		<AssistantPanel
			enabled={live.settings.enabled}
			onEnabledChange={(enabled) => preference.setAi({ ...preference.ai, assistant: { ...live.settings, enabled } })}
			state={live.state}
			providerName={live.providerName}
			remote={live.remote}
			issue={live.issue}
			recording={recording.isRecording}
			microphone={recording.inputDevices.length > 0}
			systemAudio={recording.outputDevices.length > 0}
			sidesKnown={sidesKnown}
			open={open}
			onOpenChange={setOpen}
			onOpenSettings={() => openSettingsSection('ai')}
		/>
	)
}

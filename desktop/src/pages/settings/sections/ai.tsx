import { openUrl } from '@tauri-apps/plugin-opener'
import { useEffect, useState } from 'react'
import { Check, ChevronRight, Copy, Download, ExternalLink } from 'lucide-react'
import { siOllama } from 'simple-icons'
import { toast } from 'sonner'
import { OPENAI_PATH } from '~/components/brand-glyph'
import { m } from '~/paraglide/messages.js'
import { assistantSetupIssue, defaultModel, isLocalEndpoint, type AiPlatform, type AiSettings, type AssistantSetupIssue } from '~/lib/ai'
import { errorMessage } from '~/lib/errors'
import { downloadStreamingModel, useStreamingModel } from '~/lib/streaming-model'
import NumberField from '~/components/number-field'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Spinner } from '~/components/ui/spinner'
import { Switch } from '~/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { ActionRow, IconAction, SettingsGroup, SettingsNote, SettingsRow, rowControlClass, type SettingsViewModel } from './shared'

export type AiTaskId = keyof AiSettings['tasks']

const inlineLinkClass = 'h-6 w-6 rounded-md [&_svg]:size-3.5'

function LabelWithLink({ label, tooltip, onClick }: { label: string; tooltip: string; onClick: () => void }) {
	return (
		<span className="inline-flex items-center gap-1">
			{label}
			<IconAction label={tooltip} icon={<ExternalLink />} onClick={onClick} className={inlineLinkClass} />
		</span>
	)
}

/** Brand marks for the local providers, so the picker reads at a glance. */
const platformIcons: Record<AiPlatform, { path: string; title: string }> = {
	ollama: { path: siOllama.path, title: siOllama.title },
	openai: { path: OPENAI_PATH, title: 'OpenAI' },
}

function PlatformOption({ platform }: { platform: AiPlatform }) {
	const icon = platformIcons[platform]
	return (
		<span className="flex items-center gap-2">
			<svg viewBox="0 0 24 24" role="img" aria-hidden className="h-4 w-4 shrink-0">
				<path d={icon.path} fill="currentColor" />
			</svg>
			<span className="capitalize">{platform === 'openai' ? 'OpenAI Compatible' : platform}</span>
		</span>
	)
}

/**
 * A base URL that only commits when its host is loopback. The draft stays visible so the person
 * can correct a typo, while a remote address is refused and explained instead of being saved.
 */
export function LocalEndpointRow({
	label,
	hint,
	description,
	value,
	placeholder,
	onCommit,
}: {
	label: string
	/** Short visible description under the label. */
	hint: string
	/** Longer explanation behind the info icon. */
	description: string
	value: string
	placeholder?: string
	onCommit: (value: string) => void
}) {
	const [draft, setDraft] = useState(value)
	useEffect(() => setDraft(value), [value])
	const local = isLocalEndpoint(draft)
	return (
		<SettingsRow label={label} hint={local ? hint : <span className="text-destructive">{m.localEndpointRequired()}</span>} description={description}>
			<Input
				value={draft}
				onChange={(event) => {
					const next = event.target.value
					setDraft(next)
					if (isLocalEndpoint(next)) onCommit(next)
				}}
				placeholder={placeholder}
				className={`w-64 ${rowControlClass}`}
			/>
		</SettingsRow>
	)
}

/** The preset name for a task's row: "Meeting notes", or "Custom prompt" once edited. */
export function presetLabel(preset: string) {
	const labels: Record<string, () => string> = {
		summary: m.presetSummary,
		'meeting-notes': m.presetMeetingNotes,
		tldr: m.presetTldr,
		translate: m.presetTranslate,
		article: m.presetArticle,
		punctuation: m.presetPunctuation,
		formal: m.presetFormal,
		casual: m.presetCasual,
	}
	return labels[preset]?.() ?? m.presetCustom()
}

function issueLabel(issue: AssistantSetupIssue) {
	if (issue === 'model') return m.assistantIssueModel()
	if (issue === 'baseUrl') return m.assistantIssueBaseUrl()
	return ''
}

/**
 * The live assistant's behaviour. Its provider, endpoint and model are the shared AI connection
 * above, so changing the local model changes summaries, questions and hints together.
 */
function AssistantSettingsGroup({ vm }: { vm: SettingsViewModel }) {
	const { ai, setAi } = vm.preference
	const settings = ai.assistant
	const set = (patch: Partial<AiSettings['assistant']>) => setAi({ ...ai, assistant: { ...settings, ...patch } })
	const issue = assistantSetupIssue(ai.connection)
	const test = vm.assistantTest
	const streaming = useStreamingModel()
	const readyModel = streaming.state.status === 'ready' ? streaming.state : null
	const streamingReady = readyModel !== null
	const missingModel = streaming.state.status === 'missing' ? streaming.state.model : null
	const [downloading, setDownloading] = useState(false)

	async function downloadLiveModel() {
		if (!missingModel) return
		setDownloading(true)
		try {
			const path = await downloadStreamingModel(missingModel)
			if (path) {
				toast.success(m.downloadComplete())
				// The gate flips as soon as the file passes its integrity check, without a restart.
				await streaming.refresh()
			}
		} catch (error) {
			console.error('failed to download the live model:', error)
			toast.error(errorMessage(error))
		} finally {
			setDownloading(false)
		}
	}

	const liveModelDescription = readyModel
		? m.assistantLiveModelReady({ model: readyModel.displayName })
		: streaming.state.status === 'missing'
			? missingModel
				? m.assistantLiveModelMissing({ model: missingModel.name })
				: m.assistantLiveModelUnavailable()
			: m.assistantCheckingModel()

	return (
		<SettingsGroup title={m.assistantSettingsTitle()} description={m.assistantSettingsInfo()}>
			<SettingsRow label={m.assistantEnable()} hint={liveModelDescription}>
				{streaming.state.status === 'missing' && missingModel && (
					<Button variant="outline" size="sm" className="rounded-lg" onClick={() => void downloadLiveModel()} disabled={downloading}>
						{downloading ? <Spinner className="h-3.5 w-3.5" /> : <Download className="h-3.5 w-3.5" />}
						{m.downloadModel()}
					</Button>
				)}
				<Switch checked={streamingReady && settings.enabled} disabled={!streamingReady} onCheckedChange={(enabled) => set({ enabled })} />
			</SettingsRow>
			<SettingsNote>
				<span className="italic">{m.assistantLiveModelInfo()}</span>
			</SettingsNote>

			<SettingsRow label={m.assistantMaxRequests()} hint={m.assistantMaxRequestsInfo()} description={m.assistantMaxRequestsExplanation()}>
				<NumberField
					aria-label={m.assistantMaxRequests()}
					value={settings.maxRequests}
					min={1}
					max={1000}
					step={1}
					onChange={(maxRequests) => set({ maxRequests })}
				/>
			</SettingsRow>

			<SettingsRow label={m.assistantTimeout()} hint={m.assistantTimeoutInfo()} description={m.assistantTimeoutExplanation()}>
				<NumberField
					aria-label={m.assistantTimeout()}
					value={settings.timeoutSeconds}
					min={1}
					max={300}
					step={1}
					onChange={(timeoutSeconds) => set({ timeoutSeconds })}
				/>
			</SettingsRow>

			{issue && (
				<SettingsNote>
					<span className="text-destructive">{m.assistantSetupNeeded({ field: issueLabel(issue) })}</span>
				</SettingsNote>
			)}

			<SettingsRow
				label={m.assistantTestConnection()}
				hint={
					test?.status === 'ok' ? (
						<span className="text-success">{m.aiTestOk({ ms: String(test.ms) })}</span>
					) : test?.status === 'error' ? (
						<span className="text-destructive">{m.checkError()}</span>
					) : (
						m.assistantTestInfo()
					)
				}>
				<Button variant="outline" size="sm" className="rounded-lg" onClick={() => void vm.testAssistant()} disabled={test?.status === 'testing'}>
					{test?.status === 'testing' ? <Spinner className="h-3.5 w-3.5" /> : null}
					{m.runLlmCheck()}
				</Button>
			</SettingsRow>
			{test?.status === 'error' && (
				<div className="relative px-4 py-3">
					<button
						type="button"
						className="absolute end-5 top-4 cursor-pointer p-1 text-muted-foreground hover:text-foreground"
						onClick={vm.copyAssistantError}
						aria-label={m.copy()}>
						{vm.assistantErrorCopied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
					</button>
					<pre className="max-h-40 overflow-y-auto pe-8 text-xs break-all whitespace-pre-wrap text-destructive">{test.error}</pre>
				</div>
			)}
		</SettingsGroup>
	)
}

/**
 * AI in settings: the local connection once, then one row per task. Each task has its own switch
 * and its own prompt page, so tuning summaries never changes what dictation does to a sentence.
 */
export function AiSection({ vm, onOpenPrompt }: { vm: SettingsViewModel; onOpenPrompt: (task: AiTaskId) => void }) {
	const { ai, setAi } = vm.preference
	const { connection, tasks } = ai
	// Any edit of the connection acknowledges the migration notice; a refused remote URL never lands.
	const setConnection = (patch: Partial<AiSettings['connection']>) => setAi({ ...ai, connection: { ...connection, ...patch }, notice: null })
	const setTask = <T extends AiTaskId>(task: T, patch: Partial<AiSettings['tasks'][T]>) =>
		setAi({ ...ai, tasks: { ...tasks, [task]: { ...tasks[task], ...patch } } })
	const test = vm.aiTest

	return (
		<div className="space-y-6">
			<SettingsGroup title={m.aiTasks()}>
				<SettingsRow label={m.aiSummaryTask()} hint={presetLabel(tasks.summary.preset)}>
					<Button variant="outline" size="sm" className="rounded-lg" onClick={() => onOpenPrompt('summary')}>
						{m.aiEditPrompt()}
					</Button>
					<Switch checked={tasks.summary.enabled} onCheckedChange={(enabled) => setTask('summary', { enabled })} />
				</SettingsRow>
				{tasks.summary.enabled && (
					<SettingsRow label={m.autoSummarizeOnFinish()} hint={m.autoSummarizeOnFinishInfo()} description={m.autoSummarizeOnFinishExplanation()}>
						<Switch checked={tasks.summary.autoOnFinish} onCheckedChange={(autoOnFinish) => setTask('summary', { autoOnFinish })} />
					</SettingsRow>
				)}
				<SettingsRow label={m.aiDictationTask()} hint={presetLabel(tasks.dictation.preset)}>
					<Button variant="outline" size="sm" className="rounded-lg" onClick={() => onOpenPrompt('dictation')}>
						{m.aiEditPrompt()}
					</Button>
					<Switch checked={tasks.dictation.enabled} onCheckedChange={(enabled) => setTask('dictation', { enabled })} />
				</SettingsRow>
			</SettingsGroup>

			<SettingsGroup title={m.connection()}>
				<SettingsRow label={m.llmPlatform()} hint={m.infoLlmPlatform()} description={m.llmPlatformExplanation()}>
					<Select value={connection.platform} onValueChange={(platform: AiPlatform) => setConnection({ platform, model: defaultModel(platform) })}>
						<SelectTrigger className={`w-52 ${rowControlClass}`}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{(['ollama', 'openai'] as const).map((name) => (
								<SelectItem key={name} value={name}>
									<PlatformOption platform={name} />
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</SettingsRow>

				{connection.platform === 'ollama' && (
					<>
						<LocalEndpointRow
							label={m.ollamaBaseUrl()}
							hint={m.infoOllamaBaseUrl()}
							description={m.ollamaBaseUrlExplanation()}
							value={connection.ollamaBaseUrl}
							onCommit={(ollamaBaseUrl) => setConnection({ ollamaBaseUrl })}
						/>
						<SettingsRow
							label={
								<LabelWithLink
									label={m.llmModel()}
									tooltip={m.findHere()}
									onClick={() => openUrl(`https://ollama.com/library/${connection.model}`)}
								/>
							}
							hint={m.infoLlmModel()}
							description={m.llmModelExplanation()}>
							<Input
								value={connection.model}
								onChange={(e) => setConnection({ model: e.target.value })}
								placeholder={defaultModel('ollama')}
								className={`w-64 ${rowControlClass}`}
							/>
						</SettingsRow>
					</>
				)}

				{connection.platform === 'openai' && (
					<>
						<LocalEndpointRow
							label={m.baseUrl()}
							hint={m.infoBaseUrl()}
							description={m.baseUrlExplanation()}
							value={connection.openaiBaseUrl}
							placeholder="http://localhost:11434/v1"
							onCommit={(openaiBaseUrl) => setConnection({ openaiBaseUrl })}
						/>
						<SettingsRow label={m.apiKey()} hint={m.infoApiKey()} description={m.apiKeyExplanation()}>
							<Input
								value={connection.openaiApiKey}
								onChange={(e) => setConnection({ openaiApiKey: e.target.value })}
								placeholder={m.optionalLocalServerKey()}
								type="password"
								className={`w-64 ${rowControlClass}`}
							/>
						</SettingsRow>
						<SettingsRow label={m.llmModel()} hint={m.infoLlmModel()} description={m.llmModelExplanation()}>
							<Input
								value={connection.model}
								onChange={(e) => setConnection({ model: e.target.value })}
								placeholder={defaultModel('openai')}
								className={`w-64 ${rowControlClass}`}
							/>
						</SettingsRow>
					</>
				)}

				<SettingsRow label={m.contextSize()} hint={m.infoContextSize()} description={m.contextSizeExplanation()}>
					<NumberField
						aria-label={m.contextSize()}
						value={connection.contextTokens}
						min={4096}
						max={1_048_576}
						step={4096}
						onChange={(contextTokens) => setConnection({ contextTokens })}
					/>
				</SettingsRow>
				<SettingsNote>
					<span className="italic">{m.contextSizeRuleOfThumb()}</span>
				</SettingsNote>
				<SettingsNote>
					<span className="italic">{m.aiLocalOnlyInfo()}</span>
				</SettingsNote>

				<SettingsRow
					label={m.aiTestConnection()}
					hint={
						test?.status === 'ok' ? (
							<span className="text-success">{m.aiTestOk({ ms: String(test.ms) })}</span>
						) : test?.status === 'error' ? (
							<span className="text-destructive">{m.checkError()}</span>
						) : (
							m.aiTestInfo()
						)
					}>
					<Button variant="outline" size="sm" className="rounded-lg" onClick={() => void vm.testAi()} disabled={test?.status === 'testing'}>
						{test?.status === 'testing' ? <Spinner className="h-3.5 w-3.5" /> : null}
						{m.runLlmCheck()}
					</Button>
				</SettingsRow>
				{test?.status === 'error' && (
					<div className="relative px-4 py-3">
						<button
							type="button"
							className="absolute end-5 top-4 cursor-pointer p-1 text-muted-foreground hover:text-foreground"
							onClick={vm.copyAiError}
							aria-label={m.copy()}>
							{vm.aiErrorCopied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
						</button>
						<pre className="max-h-40 overflow-y-auto pe-8 text-xs break-all whitespace-pre-wrap text-destructive">{test.error}</pre>
					</div>
				)}
			</SettingsGroup>

			<AssistantSettingsGroup vm={vm} />
		</div>
	)
}

/** A row for another section that points into the AI page: state on the right, arrow to go. */
export function AiTaskLink({ label, enabled, onClick }: { label: string; enabled: boolean; onClick: () => void }) {
	return (
		<ActionRow
			label={label}
			hint={enabled ? m.on() : m.off()}
			icon={<ChevronRight className="h-4 w-4 rtl:rotate-180" />}
			onClick={onClick}
			activateOnClick
		/>
	)
}

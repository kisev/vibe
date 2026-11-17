/** The pre-3.2 shape of `summarize.llm`, kept only for migration. */
export interface LegacyLlmConfig {
	platform?: string
	enabled?: boolean
	model?: string
	prompt?: string
	contextTokens?: number
	maxTokens?: number
	claudeApiKey?: string
	ollamaBaseUrl?: string
	openaiBaseUrl?: string
	openaiApiKey?: string
}

/**
 * AI in Vibe: one local connection, separate tasks.
 *
 * The connection is where the model lives. A task is one thing Vibe asks it to do, with
 * its own switch and its own prompt, so tuning the summary never changes what dictation
 * does to a sentence. Prompts belong to tasks, so changing the platform keeps them.
 *
 * Only services on this machine are allowed: Ollama, or an OpenAI-compatible server on a
 * loopback host. A transcript never leaves the device through the app.
 */

export type AiPlatform = 'ollama' | 'openai'

/**
 * The live assistant no longer carries its own provider or keys: summaries, questions and
 * hints share `AiConnection`. Only behaviour belongs here.
 */
export interface AssistantSettings {
	/** Opt-in: off by default, so nothing is requested until the person turns it on. */
	enabled: boolean
	/** Per-session request cap, the cost guard shown in the panel. */
	maxRequests: number
	/** Hard ceiling for one hint request; a hung local server is abandoned at this point. */
	timeoutSeconds: number
}

export interface AiConnection {
	platform: AiPlatform
	model: string
	contextTokens: number
	ollamaBaseUrl: string
	/** An OpenAI-compatible server on loopback; a key is optional and stays on this machine. */
	openaiBaseUrl: string
	openaiApiKey: string
}

export interface AiTask {
	enabled: boolean
	/** A preset id from `presets`, or `custom` once the prompt was edited. */
	preset: string
	prompt: string
}

/** Why a stored configuration was rewritten on upgrade. */
export type AiNotice = 'remote-provider-removed'

export interface AiSettings {
	connection: AiConnection
	assistant: AssistantSettings
	tasks: {
		summary: AiTask & { autoOnFinish: boolean }
		dictation: AiTask
	}
	/** Set once when an old remote or CLI configuration was migrated; cleared on the next edit. */
	notice: AiNotice | null
}

/** The shapes older builds wrote into `ai`; read through `normalizeAiSettings`. */
export interface LegacyAiSettings {
	connection?: Omit<Partial<AiConnection>, 'platform'> & { platform?: string; claudeApiKey?: string }
	assistant?: Partial<AssistantSettings> & {
		provider?: string
		model?: string
		claudeApiKey?: string
		openaiBaseUrl?: string
		openaiApiKey?: string
		cliCommand?: string
		cliArgs?: string[]
		cliLocal?: boolean
		cliTimeoutSeconds?: number
	}
	tasks?: Partial<AiSettings['tasks']>
	notice?: AiNotice | null
}

export const PLACEHOLDERS = {
	transcript: '{transcript}',
	text: '{text}',
	language: '{language}',
	speakers: '{speakers}',
} as const

const RULE = 'Output only the requested content. No introductions, explanations, or commentary.'

export interface Preset {
	id: string
	task: 'summary' | 'dictation'
	prompt: string
}

/** Starting points. Picking one fills the prompt; editing the prompt makes it "custom". */
export const presets: Preset[] = [
	{
		id: 'summary',
		task: 'summary',
		prompt: `${RULE}\n\nWrite a concise summary of this transcript in {language} using markdown. Include:\n- A short overview paragraph\n- 3-5 key takeaways as bullet points\n- Action items as a checklist if there are any\n\n"""\n{transcript}\n"""`,
	},
	{
		id: 'meeting-notes',
		task: 'summary',
		prompt: `${RULE}\n\nTurn this transcript into structured meeting notes in {language} using markdown. Include:\n- **Topics discussed** as headings\n- Key points under each topic\n- **Decisions** highlighted in bold\n- **Action items** as a checklist at the end\n\n"""\n{transcript}\n"""`,
	},
	{
		id: 'tldr',
		task: 'summary',
		prompt: `${RULE}\n\nWrite a TL;DR of this transcript in {language} using markdown. Start with a one-paragraph overview, then list the 3-5 most important takeaways as bold bullet points.\n\n"""\n{transcript}\n"""`,
	},
	{
		id: 'translate',
		task: 'summary',
		prompt: `${RULE}\n\nTranslate this transcript into {language} (the current app language). Preserve the original structure and formatting. Use markdown headings and paragraphs. Do not wrap the output in fenced code blocks.\n\n"""\n{transcript}\n"""`,
	},
	{
		id: 'article',
		task: 'summary',
		prompt: `${RULE}\n\nRewrite this transcript as a clean, well-structured article in {language}. Use markdown headings and paragraphs.\n\n"""\n{transcript}\n"""`,
	},
	{
		id: 'punctuation',
		task: 'dictation',
		prompt: `${RULE}\n\nThis is dictated speech. Fix punctuation, capitalization and obvious speech-to-text mistakes. Keep every word and the original language; do not add, remove, translate, summarize or rephrase anything. Return the corrected text only.\n\n"""\n{text}\n"""`,
	},
	{
		id: 'formal',
		task: 'dictation',
		prompt: `${RULE}\n\nThis is dictated speech. Rewrite it as polished, formal prose in the same language, keeping the meaning and every fact. Return the text only.\n\n"""\n{text}\n"""`,
	},
	{
		id: 'casual',
		task: 'dictation',
		prompt: `${RULE}\n\nThis is dictated speech. Make it read like a relaxed chat message in the same language, keeping the meaning. Return the text only.\n\n"""\n{text}\n"""`,
	},
]

export function presetPrompt(id: string) {
	return presets.find((preset) => preset.id === id)?.prompt ?? ''
}

/** The default model for a platform, so switching platforms never leaves another provider's name. */
export function defaultModel(platform: AiPlatform) {
	return platform === 'ollama' ? 'gemma4:e2b' : 'llama3.1'
}

/** Every endpoint the app accepts has to be on this machine. */
export function isLocalEndpoint(baseUrl: string): boolean {
	try {
		const url = new URL(baseUrl)
		if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
		const host = url.hostname
			.replace(/^\[|\]$/g, '')
			.replace(/\.$/, '')
			.toLowerCase()
		return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host)
	} catch {
		return false
	}
}

/** The endpoint the selected platform actually calls. */
export function connectionEndpoint(connection: AiConnection): string {
	return connection.platform === 'ollama' ? connection.ollamaBaseUrl : connection.openaiBaseUrl
}

/** True when the selected endpoint is on this machine. */
export function isLocalConnection(connection: AiConnection): boolean {
	return isLocalEndpoint(connectionEndpoint(connection))
}

/** The exact refusal used at request time, so a stale config cannot reach a remote service. */
export const LOCAL_ONLY_ERROR = 'Vibe only connects to AI services on this machine. Use localhost, 127.0.0.1 or ::1.'

export function assertLocalConnection(connection: AiConnection): void {
	if (!isLocalConnection(connection)) throw new Error(LOCAL_ONLY_ERROR)
}

/** The field that still needs a value before an AI request can run, or null when ready. */
export type AssistantSetupIssue = 'model' | 'baseUrl' | null

export function connectionSetupIssue(connection: AiConnection): AssistantSetupIssue {
	if (!connection.model.trim()) return 'model'
	if (!isLocalConnection(connection)) return 'baseUrl'
	return null
}

/** Kept as the name the assistant panel and hook have always used. */
export const assistantSetupIssue = connectionSetupIssue

export const DEFAULT_ASSISTANT: AssistantSettings = {
	enabled: false,
	maxRequests: 120,
	timeoutSeconds: 30,
}

export const DEFAULT_AI: AiSettings = {
	connection: {
		platform: 'ollama',
		model: defaultModel('ollama'),
		contextTokens: 65_536,
		ollamaBaseUrl: 'http://localhost:11434',
		// Ollama's own OpenAI-compatible API, so the default also points at this machine.
		openaiBaseUrl: 'http://localhost:11434/v1',
		openaiApiKey: '',
	},
	assistant: DEFAULT_ASSISTANT,
	tasks: {
		summary: { enabled: false, autoOnFinish: false, preset: 'summary', prompt: presetPrompt('summary') },
		dictation: { enabled: false, preset: 'punctuation', prompt: presetPrompt('punctuation') },
	},
	notice: null,
}

function normalizeTasks(stored: Partial<AiSettings['tasks']> | undefined): AiSettings['tasks'] {
	return {
		summary: { ...DEFAULT_AI.tasks.summary, ...stored?.summary },
		dictation: { ...DEFAULT_AI.tasks.dictation, ...stored?.dictation },
	}
}

/** A stored endpoint is kept only when it is on this machine; anything else resets to the default. */
function localEndpointOrDefault(value: unknown, fallback: string): string {
	return typeof value === 'string' && isLocalEndpoint(value) ? value : fallback
}

function normalizeConnection(stored: (Omit<Partial<AiConnection>, 'platform'> & { platform?: string }) | undefined): AiConnection {
	const platform: AiPlatform = stored?.platform === 'openai' || stored?.platform === 'ollama' ? stored.platform : DEFAULT_AI.connection.platform
	return {
		platform,
		model: typeof stored?.model === 'string' ? stored.model : defaultModel(platform),
		contextTokens: typeof stored?.contextTokens === 'number' ? stored.contextTokens : DEFAULT_AI.connection.contextTokens,
		ollamaBaseUrl: localEndpointOrDefault(stored?.ollamaBaseUrl, DEFAULT_AI.connection.ollamaBaseUrl),
		openaiBaseUrl: localEndpointOrDefault(stored?.openaiBaseUrl, DEFAULT_AI.connection.openaiBaseUrl),
		openaiApiKey: stored?.openaiApiKey ?? '',
	}
}

/** True when a stored connection names a provider or endpoint the app no longer accepts. */
function connectionWasRemote(stored: LegacyAiSettings['connection'] | undefined): boolean {
	if (!stored || typeof stored !== 'object' || !stored.platform) return false
	if (stored.platform === 'claude') return true
	if (stored.platform === 'openai') return !isLocalEndpoint(stored.openaiBaseUrl ?? '')
	if (stored.platform === 'ollama') return !isLocalEndpoint(stored.ollamaBaseUrl ?? DEFAULT_AI.connection.ollamaBaseUrl)
	return true
}

/** True when an enabled old assistant block pointed at a remote service or a CLI executable. */
function assistantWasRemote(stored: LegacyAiSettings['assistant'] | undefined): boolean {
	if (!stored || typeof stored !== 'object' || !stored.enabled) return false
	if (stored.provider === 'claude' || stored.provider === 'cli') return true
	if (stored.provider === 'openai') return !isLocalEndpoint(stored.openaiBaseUrl ?? '')
	return false
}

function localAssistantConnection(stored: LegacyAiSettings['assistant'] | undefined): AiConnection | null {
	if (stored?.provider !== 'openai' || !isLocalEndpoint(stored.openaiBaseUrl ?? '')) return null
	return {
		...DEFAULT_AI.connection,
		platform: 'openai',
		model: stored.model?.trim() || defaultModel('openai'),
		openaiBaseUrl: stored.openaiBaseUrl!,
		openaiApiKey: stored.openaiApiKey ?? '',
	}
}

/**
 * Fill in settings an older build wrote, and migrate the providers this build no longer offers.
 *
 * A configuration that used Claude, a remote OpenAI-compatible endpoint or a CLI is rewritten:
 * its unsupported fields are dropped, both tasks and the assistant are switched off, and `notice`
 * says why. A local assistant configuration from the old separate connection is folded into the
 * shared one when there is nothing local to keep.
 */
export function normalizeAiSettings(stored: Partial<LegacyAiSettings> | null | undefined): AiSettings {
	const tasks = normalizeTasks(stored?.tasks)
	const storedConnection = stored?.connection
	const storedAssistant = stored?.assistant
	const dropped = connectionWasRemote(storedConnection) || assistantWasRemote(storedAssistant)

	let connection: AiConnection
	if (storedConnection && !connectionWasRemote(storedConnection)) {
		connection = normalizeConnection(storedConnection)
	} else {
		connection = localAssistantConnection(storedAssistant) ?? normalizeConnection(undefined)
	}

	const assistant: AssistantSettings = {
		enabled: dropped ? false : Boolean(storedAssistant?.enabled),
		maxRequests: typeof storedAssistant?.maxRequests === 'number' ? storedAssistant.maxRequests : DEFAULT_AI.assistant.maxRequests,
		timeoutSeconds:
			typeof storedAssistant?.timeoutSeconds === 'number'
				? storedAssistant.timeoutSeconds
				: typeof storedAssistant?.cliTimeoutSeconds === 'number'
					? storedAssistant.cliTimeoutSeconds
					: DEFAULT_AI.assistant.timeoutSeconds,
	}

	return {
		connection,
		assistant,
		tasks: dropped
			? {
					summary: { ...tasks.summary, enabled: false, autoOnFinish: false },
					dictation: { ...tasks.dictation, enabled: false },
				}
			: tasks,
		notice: dropped ? 'remote-provider-removed' : (stored?.notice ?? null),
	}
}

/** A stored URL for either platform, even the inactive one, must not point off this machine. */
function storedConnectionHasRemoteEndpoint(connection: object): boolean {
	const record = connection as Record<string, unknown>
	for (const key of ['ollamaBaseUrl', 'openaiBaseUrl']) {
		const value = record[key]
		if (typeof value === 'string' && value.trim() && !isLocalEndpoint(value)) return true
	}
	return false
}

/**
 * Whether the stored `ai` object still carries the old provider fields. Used once at boot to write
 * the migrated shape back, so a remote endpoint is not left in the config file.
 */
export function aiSettingsNeedMigration(stored: unknown): boolean {
	if (!stored || typeof stored !== 'object') return false
	const value = stored as Record<string, unknown>
	const connection = value.connection
	const assistant = value.assistant
	if (!connection || typeof connection !== 'object') return true
	const platform = (connection as Record<string, unknown>).platform
	if (platform !== 'ollama' && platform !== 'openai') return true
	if ('claudeApiKey' in connection) return true
	if (storedConnectionHasRemoteEndpoint(connection)) return true
	if (assistant && typeof assistant === 'object') {
		for (const key of ['provider', 'claudeApiKey', 'openaiBaseUrl', 'openaiApiKey', 'cliCommand', 'cliArgs', 'cliLocal', 'cliTimeoutSeconds']) {
			if (key in assistant) return true
		}
	}
	return !('notice' in value)
}

/** Old `%s` prompts become `{transcript}` or `{text}`; anything else is left alone. */
export function modernizePrompt(prompt: string, task: 'summary' | 'dictation') {
	return prompt.replace(/%s/g, task === 'summary' ? PLACEHOLDERS.transcript : PLACEHOLDERS.text)
}

/**
 * The single `summarize.llm` object that served both summaries and dictation becomes a
 * connection plus two tasks. Its prompt was written for summaries, so it goes there;
 * dictation gets the punctuation preset, on only if the old switch was on, since that
 * switch used to run the summary prompt over dictated text.
 *
 * A remote Claude/OpenAI endpoint is never carried over: the connection falls back to local
 * defaults, both tasks stay off and the notice explains the removed provider.
 */
export function migrateLegacy(legacy: LegacyLlmConfig | null | undefined, autoSummarizeOnFinish = false): AiSettings {
	if (!legacy || typeof legacy !== 'object') return DEFAULT_AI
	const platform: AiPlatform = legacy.platform === 'openai' ? 'openai' : 'ollama'
	const remote =
		legacy.platform === 'claude' ||
		(legacy.platform === undefined && Boolean(legacy.enabled || legacy.claudeApiKey?.trim())) ||
		(legacy.platform === 'openai' && !isLocalEndpoint(legacy.openaiBaseUrl ?? '')) ||
		(legacy.platform === 'ollama' && !isLocalEndpoint(legacy.ollamaBaseUrl ?? DEFAULT_AI.connection.ollamaBaseUrl))

	const prompt = legacy.prompt?.trim() ? modernizePrompt(legacy.prompt, 'summary') : presetPrompt('summary')
	const isDefault = presets.some((preset) => preset.task === 'summary' && preset.prompt === prompt)
	const enabled = Boolean(legacy.enabled) && !remote
	const connection: AiConnection = remote
		? DEFAULT_AI.connection
		: {
				platform,
				model: legacy.model || defaultModel(platform),
				contextTokens: legacy.contextTokens ?? DEFAULT_AI.connection.contextTokens,
				ollamaBaseUrl: localEndpointOrDefault(legacy.ollamaBaseUrl, DEFAULT_AI.connection.ollamaBaseUrl),
				openaiBaseUrl:
					platform === 'openai'
						? localEndpointOrDefault(legacy.openaiBaseUrl, DEFAULT_AI.connection.openaiBaseUrl)
						: DEFAULT_AI.connection.openaiBaseUrl,
				openaiApiKey: platform === 'openai' ? (legacy.openaiApiKey ?? '') : '',
			}
	return {
		connection,
		assistant: DEFAULT_ASSISTANT,
		tasks: {
			summary: {
				enabled,
				autoOnFinish: Boolean(enabled && autoSummarizeOnFinish),
				preset: isDefault ? 'summary' : 'custom',
				prompt,
			},
			dictation: { ...DEFAULT_AI.tasks.dictation, enabled },
		},
		notice: remote ? 'remote-provider-removed' : null,
	}
}

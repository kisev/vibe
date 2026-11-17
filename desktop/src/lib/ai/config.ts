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
 * AI in Vibe: one connection, separate tasks.
 *
 * The connection is where the model lives. A task is one thing Vibe asks it to do, with
 * its own switch and its own prompt, so tuning the summary never changes what dictation
 * does to a sentence. Prompts belong to tasks, so changing the platform keeps them.
 */

export type AiPlatform = 'ollama' | 'claude' | 'openai'

/** Where the live assistant sends its hint prompts. */
export type AssistantProviderKind = 'claude' | 'openai' | 'cli'

/**
 * The live assistant is its own connection: it runs during a meeting and must be able to point at
 * a small local model without changing what summaries use. `remote` is derived from the endpoint,
 * never stored, so a moved base URL cannot keep a stale "stays on this machine" claim.
 */
export interface AssistantSettings {
	/** Opt-in: off by default, so nothing is requested until the person turns it on. */
	enabled: boolean
	provider: AssistantProviderKind
	/** Model for the API providers; the CLI adapter uses its own configured model. */
	model: string
	claudeApiKey: string
	openaiBaseUrl: string
	openaiApiKey: string
	/** Executable run directly (no shell) with the prompt on stdin. */
	cliCommand: string
	/** Arguments passed as an array; one argument per entry, never split by the app. */
	cliArgs: string[]
	/** True when the executable talks only to something on this machine. */
	cliLocal: boolean
	/** Hard ceiling for one CLI run; a hung process is killed at this point. */
	cliTimeoutSeconds: number
	/** Per-session request cap, the cost guard shown in the panel. */
	maxRequests: number
}

export interface AiConnection {
	platform: AiPlatform
	model: string
	contextTokens: number
	claudeApiKey: string
	ollamaBaseUrl: string
	openaiBaseUrl: string
	openaiApiKey: string
}

export interface AiTask {
	enabled: boolean
	/** A preset id from `presets`, or `custom` once the prompt was edited. */
	preset: string
	prompt: string
}

export interface AiSettings {
	connection: AiConnection
	assistant: AssistantSettings
	tasks: {
		summary: AiTask & { autoOnFinish: boolean }
		dictation: AiTask
	}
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

export const DEFAULT_AI: AiSettings = {
	connection: {
		platform: 'claude',
		model: defaultModel('claude'),
		contextTokens: 65_536,
		claudeApiKey: '',
		ollamaBaseUrl: 'http://localhost:11434',
		openaiBaseUrl: 'https://api.openai.com/v1',
		openaiApiKey: '',
	},
	assistant: {
		enabled: false,
		provider: 'claude',
		model: defaultModel('claude'),
		claudeApiKey: '',
		// A local OpenAI-compatible server is the privacy-preserving default: nothing leaves the box.
		openaiBaseUrl: 'http://localhost:11434/v1',
		openaiApiKey: '',
		cliCommand: 'claude',
		cliArgs: ['-p'],
		// `claude`, `codex` and `opencode` normally reach a hosted model, so remote is the honest default.
		cliLocal: false,
		cliTimeoutSeconds: 30,
		maxRequests: 120,
	},
	tasks: {
		summary: { enabled: false, autoOnFinish: false, preset: 'summary', prompt: presetPrompt('summary') },
		dictation: { enabled: false, preset: 'punctuation', prompt: presetPrompt('punctuation') },
	},
}

/**
 * Fill in settings an older build wrote before a field existed. The config file is read once at
 * boot, so a missing `assistant` object would otherwise reach the panel as `undefined`.
 */
export function normalizeAiSettings(stored: Partial<AiSettings> | null | undefined): AiSettings {
	const tasks = stored?.tasks ?? DEFAULT_AI.tasks
	return {
		connection: { ...DEFAULT_AI.connection, ...stored?.connection },
		assistant: { ...DEFAULT_AI.assistant, ...stored?.assistant },
		tasks: {
			summary: { ...DEFAULT_AI.tasks.summary, ...tasks.summary },
			dictation: { ...DEFAULT_AI.tasks.dictation, ...tasks.dictation },
		},
	}
}

/** The field that still needs a value before a live session can start, or null when ready. */
export type AssistantSetupIssue = 'model' | 'claudeKey' | 'baseUrl' | 'cliCommand' | null

export function assistantSetupIssue(settings: AssistantSettings): AssistantSetupIssue {
	if (!settings.model.trim() && settings.provider !== 'cli') return 'model'
	if (settings.provider === 'claude') return settings.claudeApiKey.trim() ? null : 'claudeKey'
	if (settings.provider === 'openai') {
		try {
			new URL(settings.openaiBaseUrl)
			return null
		} catch {
			return 'baseUrl'
		}
	}
	return settings.cliCommand.trim() ? null : 'cliCommand'
}

/** The default model for a platform, so switching platforms never leaves a Claude model on Ollama. */
export function defaultModel(platform: AiPlatform) {
	return platform === 'ollama' ? 'gemma4:e2b' : platform === 'openai' ? 'gpt-5.6-luna' : 'claude-sonnet-5'
}

/** The assistant's default model per provider; the CLI brings its own. */
export function defaultAssistantModel(provider: AssistantProviderKind) {
	return provider === 'cli' ? '' : defaultModel(provider)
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
 */
export function migrateLegacy(legacy: LegacyLlmConfig | null | undefined, autoSummarizeOnFinish = false): AiSettings {
	if (!legacy || typeof legacy !== 'object') return DEFAULT_AI
	const platform: AiPlatform = legacy.platform === 'ollama' || legacy.platform === 'openai' ? legacy.platform : 'claude'
	const prompt = legacy.prompt?.trim() ? modernizePrompt(legacy.prompt, 'summary') : presetPrompt('summary')
	const isDefault = presets.some((preset) => preset.task === 'summary' && preset.prompt === prompt)
	return {
		connection: {
			platform,
			model: legacy.model || defaultModel(platform),
			contextTokens: legacy.contextTokens ?? DEFAULT_AI.connection.contextTokens,
			claudeApiKey: legacy.claudeApiKey ?? '',
			ollamaBaseUrl: legacy.ollamaBaseUrl || DEFAULT_AI.connection.ollamaBaseUrl,
			openaiBaseUrl: legacy.openaiBaseUrl || DEFAULT_AI.connection.openaiBaseUrl,
			openaiApiKey: legacy.openaiApiKey ?? '',
		},
		assistant: DEFAULT_AI.assistant,
		tasks: {
			summary: {
				enabled: Boolean(legacy.enabled),
				autoOnFinish: Boolean(legacy.enabled && autoSummarizeOnFinish),
				preset: isDefault ? 'summary' : 'custom',
				prompt,
			},
			dictation: { ...DEFAULT_AI.tasks.dictation, enabled: Boolean(legacy.enabled) },
		},
	}
}

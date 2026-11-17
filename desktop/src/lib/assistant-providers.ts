import { invoke } from '@tauri-apps/api/core'
import { fetch } from '@tauri-apps/plugin-http'
import { assistantSetupIssue, type AssistantSettings } from './ai/config'

/**
 * One contract for the live assistant's provider. Every adapter answers with plain text; the
 * caller owns parsing, throttling and cancellation, so a provider only has to be one request.
 */
export interface AssistantRequest {
	/** Fixed instructions and the output shape. Never contains meeting text. */
	system: string
	/** The delimited transcript window. */
	user: string
	signal?: AbortSignal
}

export interface AssistantProvider {
	readonly name: string
	/** True when the request leaves this machine; the panel discloses it. */
	readonly remote: boolean
	ask(request: AssistantRequest): Promise<string>
}

/** Enough output for a topic line and three replies, and no reason to spend more. */
const MAX_OUTPUT_TOKENS = 512

/** loopback only: a LAN endpoint still has another machine on the far side. */
export function isLocalEndpoint(baseUrl: string): boolean {
	try {
		const host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
		return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || host === '0.0.0.0' || /^127(?:\.\d{1,3}){3}$/.test(host)
	} catch {
		return false
	}
}

export function assistantProviderInfo(settings: AssistantSettings): { name: string; remote: boolean } {
	if (settings.provider === 'cli') return { name: `CLI · ${settings.cliCommand.trim() || '—'}`, remote: !settings.cliLocal }
	if (settings.provider === 'openai') {
		return { name: settings.model.trim() || 'OpenAI-compatible', remote: !isLocalEndpoint(settings.openaiBaseUrl) }
	}
	return { name: settings.model.trim() || 'Claude', remote: true }
}

async function failure(label: string, response: Response) {
	let detail = ''
	try {
		const text = await response.text()
		try {
			const json = JSON.parse(text)
			detail = json?.error?.message ?? json?.error ?? text
		} catch {
			detail = text
		}
	} catch {
		// no body
	}
	return new Error(`${label}: ${response.status} ${response.statusText}${detail ? ` · ${String(detail).slice(0, 300)}` : ''}`)
}

class AnthropicProvider implements AssistantProvider {
	readonly name: string
	readonly remote = true
	constructor(private settings: AssistantSettings) {
		this.name = settings.model.trim() || 'Claude'
	}

	async ask({ system, user, signal }: AssistantRequest) {
		const response = await fetch('https://api.anthropic.com/v1/messages', {
			method: 'POST',
			headers: {
				// The plugin's unsafe headers keep the webview origin off the request, as the AI client does.
				Origin: '',
				Referer: '',
				'X-API-Key': this.settings.claudeApiKey,
				'anthropic-version': '2023-06-01',
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({
				model: this.settings.model,
				max_tokens: MAX_OUTPUT_TOKENS,
				system,
				messages: [{ role: 'user', content: user }],
			}),
			signal,
		})
		if (!response.ok) throw await failure('Claude', response)
		return (await response.json()).content?.[0]?.text ?? ''
	}
}

class OpenAiCompatibleProvider implements AssistantProvider {
	readonly name: string
	readonly remote: boolean
	constructor(private settings: AssistantSettings) {
		this.name = settings.model.trim() || 'OpenAI-compatible'
		this.remote = !isLocalEndpoint(settings.openaiBaseUrl)
	}

	async ask({ system, user, signal }: AssistantRequest) {
		const headers: Record<string, string> = { 'Content-Type': 'application/json' }
		if (this.settings.openaiApiKey.trim()) headers.Authorization = `Bearer ${this.settings.openaiApiKey}`
		const url = `${this.settings.openaiBaseUrl.replace(/\/+$/, '')}/chat/completions`
		// Same split as the AI client: OpenAI's newer models want `max_completion_tokens`, while
		// compatible local servers only know `max_tokens`.
		let limitKey = 'max_tokens'
		try {
			if (new URL(url).hostname.replace(/\.$/, '') === 'api.openai.com') limitKey = 'max_completion_tokens'
		} catch {
			// keep the compatible spelling; the fetch will report the URL problem itself
		}
		const response = await fetch(url, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				model: this.settings.model,
				[limitKey]: MAX_OUTPUT_TOKENS,
				temperature: 0.2,
				stream: false,
				messages: [
					{ role: 'system', content: system },
					{ role: 'user', content: user },
				],
			}),
			signal,
		})
		if (!response.ok) throw await failure('OpenAI', response)
		return (await response.json()).choices?.[0]?.message?.content ?? ''
	}
}

let cliRunCounter = 0

/** Spawns without a shell; Rust owns the timeout and the kill, so a hung tool never holds the app. */
class CliProvider implements AssistantProvider {
	readonly name: string
	readonly remote: boolean
	constructor(private settings: AssistantSettings) {
		this.name = `CLI · ${settings.cliCommand.trim()}`
		this.remote = !settings.cliLocal
	}

	async ask({ system, user, signal }: AssistantRequest) {
		cliRunCounter += 1
		const id = `assistant-cli-${Date.now()}-${cliRunCounter}`
		const cancel = () => {
			void invoke('cancel_assistant_cli', { id }).catch(() => undefined)
		}
		signal?.addEventListener('abort', cancel)
		try {
			return await invoke<string>('run_assistant_cli', {
				id,
				command: this.settings.cliCommand,
				args: this.settings.cliArgs,
				stdin: `${system}\n\n${user}`,
				timeoutMs: (Number.isFinite(this.settings.cliTimeoutSeconds) ? Math.max(1, this.settings.cliTimeoutSeconds) : 30) * 1000,
			})
		} finally {
			signal?.removeEventListener('abort', cancel)
		}
	}
}

/** Null when the provider is not configured; the panel then explains what is missing. */
export function createAssistantProvider(settings: AssistantSettings): AssistantProvider | null {
	if (assistantSetupIssue(settings) !== null) return null
	if (settings.provider === 'cli') return new CliProvider(settings)
	if (settings.provider === 'openai') return new OpenAiCompatibleProvider(settings)
	return new AnthropicProvider(settings)
}

/** One tiny round trip, so a wrong key or URL shows up in settings instead of during a meeting. */
export async function testAssistantConnection(
	settings: AssistantSettings,
): Promise<{ ok: true; ms: number; reply: string } | { ok: false; error: string }> {
	const provider = createAssistantProvider(settings)
	if (!provider) return { ok: false, error: 'Provider is not configured.' }
	const started = performance.now()
	try {
		const reply = await provider.ask({
			system: 'You are a connection test.',
			user: 'Reply with the single word OK.',
		})
		return { ok: true, ms: Math.round(performance.now() - started), reply: reply.trim().slice(0, 40) }
	} catch (error) {
		return { ok: false, error: String(error instanceof Error ? error.message : error) }
	}
}

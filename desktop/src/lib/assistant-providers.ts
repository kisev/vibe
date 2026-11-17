import { createClient } from './ai/client'
import { connectionSetupIssue, isLocalEndpoint, type AiConnection } from './ai/config'

/**
 * The live assistant uses the same local connection as summaries and questions. The caller keeps
 * throttling, parsing and cancellation, so this file only has to be one request.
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
	ask(request: AssistantRequest): Promise<string>
}

/** Enough output for a topic line and three replies, and no reason to spend more. */
const MAX_OUTPUT_TOKENS = 512

/** Exported for the endpoint tests; the same rule the connection and the client use. */
export { isLocalEndpoint }

/** The name shown in the panel, derived from the shared connection. */
export function assistantProviderInfo(connection: AiConnection): { name: string } {
	return { name: connection.model.trim() || (connection.platform === 'ollama' ? 'Ollama' : 'OpenAI-compatible') }
}

/**
 * Abort a hint request after the configured timeout, while still forwarding the session's own
 * cancellation. A local server that stops answering must not hold the assistant forever.
 */
function withTimeout(signal: AbortSignal | undefined, seconds: number): { signal: AbortSignal; dispose: () => void } {
	const controller = new AbortController()
	const forward = () => controller.abort(signal?.reason)
	if (signal?.aborted) forward()
	else signal?.addEventListener('abort', forward, { once: true })
	const ms = Math.max(1, Number.isFinite(seconds) ? seconds : 30) * 1000
	const timer = setTimeout(() => controller.abort(new Error(`The local AI service did not answer within ${ms / 1000} seconds.`)), ms)
	return {
		signal: controller.signal,
		dispose: () => {
			clearTimeout(timer)
			signal?.removeEventListener('abort', forward)
		},
	}
}

class LocalProvider implements AssistantProvider {
	readonly name: string
	constructor(
		private connection: AiConnection,
		private timeoutSeconds: number,
	) {
		this.name = assistantProviderInfo(connection).name
	}

	async ask({ system, user, signal }: AssistantRequest) {
		const timeout = withTimeout(signal, this.timeoutSeconds)
		try {
			return await createClient(this.connection).ask(user, {
				system,
				signal: timeout.signal,
				maxTokens: MAX_OUTPUT_TOKENS,
			})
		} finally {
			timeout.dispose()
		}
	}
}

/** Null when the shared connection is not usable; the panel then says which field is missing. */
export function createAssistantProvider(connection: AiConnection, timeoutSeconds: number): AssistantProvider | null {
	if (connectionSetupIssue(connection) !== null) return null
	return new LocalProvider(connection, timeoutSeconds)
}

/** One tiny round trip, so a bad endpoint shows up in settings instead of during a meeting. */
export async function testAssistantConnection(
	connection: AiConnection,
	timeoutSeconds = 30,
): Promise<{ ok: true; ms: number; reply: string } | { ok: false; error: string }> {
	const provider = createAssistantProvider(connection, timeoutSeconds)
	if (!provider) return { ok: false, error: 'The shared AI connection is not configured.' }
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

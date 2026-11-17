import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI, LOCAL_ONLY_ERROR, connectionSetupIssue, normalizeAiSettings } from './ai/config'
import { assistantProviderInfo, createAssistantProvider, isLocalEndpoint, testAssistantConnection } from './assistant-providers'

const fetchMock = vi.fn()
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: (...args: unknown[]) => fetchMock(...args) }))

afterEach(() => {
	fetchMock.mockReset()
	vi.useRealTimers()
})

const localOpenAi = { ...DEFAULT_AI.connection, platform: 'openai' as const, model: 'llama-local', openaiBaseUrl: 'http://localhost:1234/v1' }

async function ask(provider: NonNullable<ReturnType<typeof createAssistantProvider>>) {
	return provider.ask({ system: 'system instructions', user: '<transcript>\nhello\n</transcript>' })
}

describe('endpoint locality', () => {
	it('treats loopback as local and everything else as remote', () => {
		for (const url of ['http://localhost:11434/v1', 'http://127.0.0.1:8000/v1', 'http://127.8.9.10/v1', 'http://[::1]:1234/v1']) {
			expect(isLocalEndpoint(url)).toBe(true)
		}
		for (const url of ['https://api.openai.com/v1', 'http://192.168.1.10:11434/v1', 'http://0.0.0.0:11434', 'not a url']) {
			expect(isLocalEndpoint(url)).toBe(false)
		}
	})

	it('names the shared connection model', () => {
		expect(assistantProviderInfo(localOpenAi)).toEqual({ name: 'llama-local' })
		expect(assistantProviderInfo({ ...DEFAULT_AI.connection, model: '' })).toEqual({ name: 'Ollama' })
	})
})

describe('provider settings', () => {
	it('fills the assistant block an older config never had', () => {
		const normalized = normalizeAiSettings({ ...DEFAULT_AI, assistant: undefined } as never)
		expect(normalized.assistant).toEqual(DEFAULT_AI.assistant)
		expect(normalized.tasks.summary).toEqual(DEFAULT_AI.tasks.summary)
	})

	it('names the missing field without throwing', () => {
		expect(connectionSetupIssue({ ...localOpenAi, model: '' })).toBe('model')
		expect(connectionSetupIssue({ ...localOpenAi, openaiBaseUrl: 'no scheme' })).toBe('baseUrl')
		expect(connectionSetupIssue({ ...localOpenAi, openaiBaseUrl: 'https://api.openai.com/v1' })).toBe('baseUrl')
		expect(connectionSetupIssue(localOpenAi)).toBeNull()
	})
})

describe('the shared local adapter', () => {
	it('works against a local chat-completions server without a key', async () => {
		fetchMock.mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: 'TOPIC: pricing\nREPLY: ask about the cap' } }] }) })
		const provider = createAssistantProvider({ ...localOpenAi, openaiApiKey: '' }, 30)
		expect(provider).not.toBeNull()
		const text = await ask(provider!)
		expect(text).toContain('pricing')
		const [url, init] = fetchMock.mock.calls[0]
		expect(url).toBe('http://localhost:1234/v1/chat/completions')
		expect(init.headers.Authorization).toBeUndefined()
		const body = JSON.parse(init.body)
		expect(body.messages[0]).toEqual({ role: 'system', content: 'system instructions' })
		expect(body.max_tokens).toBe(512)
	})

	it('uses the shared connection, including its optional local key', async () => {
		fetchMock.mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) })
		const provider = createAssistantProvider({ ...localOpenAi, openaiApiKey: 'local-key' }, 30)
		await ask(provider!)
		expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer local-key')
	})

	it('works against Ollama as well', async () => {
		fetchMock.mockResolvedValue({ ok: true, json: async () => ({ response: 'TOPIC: deploy\nREPLY: ask about the window' }) })
		const provider = createAssistantProvider({ ...DEFAULT_AI.connection, platform: 'ollama', model: 'llama3' }, 30)
		const text = await ask(provider!)
		expect(text).toContain('deploy')
		const [url, init] = fetchMock.mock.calls[0]
		expect(url).toBe('http://localhost:11434/api/generate')
		expect(JSON.parse(init.body)).toMatchObject({ system: 'system instructions', stream: false })
	})

	it('refuses a remote endpoint instead of building a provider', async () => {
		const provider = createAssistantProvider({ ...localOpenAi, openaiBaseUrl: 'https://api.openai.com/v1' }, 30)
		expect(provider).toBeNull()
		const result = await testAssistantConnection({ ...localOpenAi, openaiBaseUrl: 'https://api.openai.com/v1' })
		expect(result).toMatchObject({ ok: false, error: 'The shared AI connection is not configured.' })
	})

	it('turns a non-streaming error body into a readable message', async () => {
		fetchMock.mockResolvedValue({
			ok: false,
			status: 502,
			statusText: 'Bad Gateway',
			text: async () => JSON.stringify({ error: { message: 'upstream is down' } }),
		})
		const result = await testAssistantConnection(localOpenAi)
		expect(result).toMatchObject({ ok: false, error: 'OpenAI: 502 Bad Gateway · upstream is down' })
	})

	it('stops a hint request that exceeds its timeout', async () => {
		vi.useFakeTimers()
		fetchMock.mockImplementation(
			(_url: string, init: { signal?: AbortSignal }) =>
				new Promise((_resolve, reject) => {
					init.signal?.addEventListener('abort', () => reject(init.signal?.reason))
				}),
		)
		const provider = createAssistantProvider(localOpenAi, 1)!
		const pending = ask(provider)
		const assertion = expect(pending).rejects.toThrow(/did not answer within 1 seconds/)
		await vi.advanceTimersByTimeAsync(1_000)
		await assertion
	})

	it('refuses a remote endpoint through the request-time guard even if a provider is bypassed', async () => {
		// A connection that became remote after the provider was built must still be refused.
		const remote = { ...localOpenAi, openaiBaseUrl: 'https://api.openai.com/v1' }
		const provider = createAssistantProvider(remote, 30)
		expect(provider).toBeNull()
		const { createClient } = await import('./ai/client')
		await expect(createClient(remote).ask('p')).rejects.toThrow(LOCAL_ONLY_ERROR)
	})
})

import { invoke } from '@tauri-apps/api/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI, assistantSetupIssue, normalizeAiSettings } from './ai/config'
import { assistantProviderInfo, createAssistantProvider, isLocalEndpoint, testAssistantConnection, type AssistantProvider } from './assistant-providers'

const fetchMock = vi.fn()
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: (...args: unknown[]) => fetchMock(...args) }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))

const invokeMock = vi.mocked(invoke)
afterEach(() => {
	fetchMock.mockReset()
	invokeMock.mockReset()
})

function settings(patch: Partial<typeof DEFAULT_AI.assistant>) {
	return { ...DEFAULT_AI.assistant, enabled: true, ...patch }
}

async function ask(provider: AssistantProvider) {
	return provider.ask({ system: 'system instructions', user: '<transcript>\nhello\n</transcript>' })
}

describe('endpoint locality', () => {
	it('treats loopback as local and everything else as remote', () => {
		for (const url of ['http://localhost:11434/v1', 'http://127.0.0.1:8000/v1', 'http://127.8.9.10/v1', 'http://[::1]:1234/v1']) {
			expect(isLocalEndpoint(url)).toBe(true)
		}
		for (const url of ['https://api.openai.com/v1', 'http://192.168.1.10:11434/v1', 'not a url']) {
			expect(isLocalEndpoint(url)).toBe(false)
		}
	})

	it('describes the provider and its destination', () => {
		expect(assistantProviderInfo(settings({ provider: 'claude', model: 'claude-x' }))).toEqual({ name: 'claude-x', remote: true })
		expect(assistantProviderInfo(settings({ provider: 'openai', model: 'llama', openaiBaseUrl: 'http://localhost:11434/v1' }))).toEqual({
			name: 'llama',
			remote: false,
		})
		expect(assistantProviderInfo(settings({ provider: 'cli', cliCommand: 'opencode' }))).toEqual({ name: 'CLI · opencode', remote: true })
		expect(assistantProviderInfo(settings({ provider: 'cli', cliCommand: 'ollama', cliLocal: true }))).toEqual({ name: 'CLI · ollama', remote: false })
	})
})

describe('provider settings', () => {
	it('fills the assistant block an older config never had', () => {
		const normalized = normalizeAiSettings({ ...DEFAULT_AI, assistant: undefined } as never)
		expect(normalized.assistant).toEqual(DEFAULT_AI.assistant)
		expect(normalized.tasks.summary).toEqual(DEFAULT_AI.tasks.summary)
	})

	it('names the missing field without throwing', () => {
		expect(assistantSetupIssue(settings({ provider: 'claude', claudeApiKey: '' }))).toBe('claudeKey')
		expect(assistantSetupIssue(settings({ provider: 'claude', model: '', claudeApiKey: 'k' }))).toBe('model')
		expect(assistantSetupIssue(settings({ provider: 'openai', model: 'm', openaiBaseUrl: 'no scheme' }))).toBe('baseUrl')
		expect(assistantSetupIssue(settings({ provider: 'cli', cliCommand: '' }))).toBe('cliCommand')
		expect(assistantSetupIssue(settings({ provider: 'openai', model: 'm' }))).toBeNull()
	})

	it('round-trips every provider field through the persisted JSON', () => {
		const stored = settings({ provider: 'cli', cliCommand: 'codex', cliArgs: ['exec', '-'], cliTimeoutSeconds: 12, maxRequests: 7 })
		const reopened = normalizeAiSettings(JSON.parse(JSON.stringify({ ...DEFAULT_AI, assistant: stored })))
		expect(reopened.assistant).toEqual(stored)
	})
})

describe('the Anthropic adapter', () => {
	it('sends the system prompt separately and returns the message text', async () => {
		fetchMock.mockResolvedValue({ ok: true, json: async () => ({ content: [{ text: 'TOPIC: hiring\nREPLY: ask about the start date' }] }) })
		const provider = createAssistantProvider(settings({ provider: 'claude', claudeApiKey: 'key', model: 'claude-x' }))
		expect(provider).not.toBeNull()
		const text = await ask(provider!)
		expect(text).toContain('TOPIC: hiring')

		const [url, init] = fetchMock.mock.calls[0]
		expect(url).toBe('https://api.anthropic.com/v1/messages')
		expect(init.headers['X-API-Key']).toBe('key')
		const body = JSON.parse(init.body)
		expect(body.system).toBe('system instructions')
		expect(body.messages).toEqual([{ role: 'user', content: '<transcript>\nhello\n</transcript>' }])
		expect(body.max_tokens).toBeGreaterThan(0)
	})
})

describe('the OpenAI-compatible adapter', () => {
	it('works against a local chat-completions server without a key', async () => {
		fetchMock.mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: 'TOPIC: pricing\nREPLY: ask about the cap' } }] }) })
		const provider = createAssistantProvider(settings({ provider: 'openai', openaiBaseUrl: 'http://localhost:1234/v1', openaiApiKey: '', model: 'local' }))
		const text = await ask(provider!)
		expect(text).toContain('pricing')
		const [url, init] = fetchMock.mock.calls[0]
		expect(url).toBe('http://localhost:1234/v1/chat/completions')
		expect(init.headers.Authorization).toBeUndefined()
		expect(JSON.parse(init.body).messages[0]).toEqual({ role: 'system', content: 'system instructions' })
	})

	it('turns a non-streaming error body into a readable message', async () => {
		fetchMock.mockResolvedValue({
			ok: false,
			status: 502,
			statusText: 'Bad Gateway',
			text: async () => JSON.stringify({ error: { message: 'upstream is down' } }),
		})
		const result = await testAssistantConnection(settings({ provider: 'openai', openaiBaseUrl: 'http://localhost:11434/v1', model: 'm' }))
		expect(result).toMatchObject({ ok: false, error: 'OpenAI: 502 Bad Gateway · upstream is down' })
	})
})

describe('the CLI adapter', () => {
	it('spawns through the Rust command with stdin and a timeout', async () => {
		invokeMock.mockResolvedValue('TOPIC: deploy\nREPLY: ask about the window')
		const provider = createAssistantProvider(settings({ provider: 'cli', cliCommand: 'opencode', cliArgs: ['run'], cliTimeoutSeconds: 9 }))
		const text = await ask(provider!)
		expect(text).toContain('deploy')
		const [command, rawArgs] = invokeMock.mock.calls[0]
		const args = rawArgs as unknown as Record<string, unknown>
		expect(command).toBe('run_assistant_cli')
		expect(args).toMatchObject({ command: 'opencode', args: ['run'], timeoutMs: 9_000 })
		expect(args.stdin).toContain('system instructions')
		expect(args.stdin).toContain('<transcript>')
	})

	it('cancels the child when the caller aborts', async () => {
		invokeMock.mockReturnValue(new Promise(() => {}))
		const provider = createAssistantProvider(settings({ provider: 'cli', cliCommand: 'claude' }))
		const controller = new AbortController()
		const pending = provider!.ask({ system: 's', user: 'u', signal: controller.signal })
		await Promise.resolve()
		controller.abort()
		await Promise.resolve()
		expect(invokeMock.mock.calls.some(([command]) => command === 'cancel_assistant_cli')).toBe(true)
		expect(pending).toBeInstanceOf(Promise)
	})

	it('reports a non-zero exit as a failed test instead of crashing settings', async () => {
		invokeMock.mockRejectedValue(new Error("assistant CLI 'claude' exited with exit status: 3: boom"))
		const result = await testAssistantConnection(settings({ provider: 'cli', cliCommand: 'claude' }))
		expect(result).toMatchObject({ ok: false })
		expect(result.ok ? '' : result.error).toContain('boom')
	})
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI, LOCAL_ONLY_ERROR, migrateLegacy, modernizePrompt, normalizeAiSettings, presetPrompt } from './config'
import { chunkLines, createClient, fillPrompt, inputBudgetBytes, testConnection } from './client'

const fetchMock = vi.fn()
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: (...args: unknown[]) => fetchMock(...args) }))

afterEach(() => fetchMock.mockReset())

describe('migrateLegacy', () => {
	it('returns the defaults with nothing to migrate', () => {
		expect(migrateLegacy(null)).toEqual(DEFAULT_AI)
		expect(migrateLegacy(undefined)).toEqual(DEFAULT_AI)
	})

	it('moves the old prompt to the summary task and gives dictation its own', () => {
		const migrated = migrateLegacy(
			{
				platform: 'ollama',
				enabled: true,
				model: 'llama3',
				prompt: 'Summarize: %s',
				ollamaBaseUrl: 'http://localhost:11434',
				contextTokens: 8192,
			} as never,
			true,
		)
		expect(migrated.connection).toMatchObject({ platform: 'ollama', model: 'llama3', ollamaBaseUrl: 'http://localhost:11434', contextTokens: 8192 })
		expect(migrated.tasks.summary).toEqual({ enabled: true, autoOnFinish: true, preset: 'custom', prompt: 'Summarize: {transcript}' })
		expect(migrated.tasks.dictation).toEqual({ enabled: true, preset: 'punctuation', prompt: presetPrompt('punctuation') })
		expect(migrated.notice).toBeNull()
	})

	it('drops a Claude configuration, keeps the tasks off and explains why', () => {
		const migrated = migrateLegacy({ platform: 'claude', enabled: true, prompt: '' } as never, true)
		expect(migrated.notice).toBe('remote-provider-removed')
		expect(migrated.connection).toEqual(DEFAULT_AI.connection)
		expect(migrated.tasks.summary.enabled).toBe(false)
		expect(migrated.tasks.summary.autoOnFinish).toBe(false)
		expect(migrated.tasks.dictation.enabled).toBe(false)
	})

	it('drops a remote OpenAI-compatible endpoint', () => {
		const migrated = migrateLegacy({ platform: 'openai', enabled: true, openaiBaseUrl: 'https://api.openai.com/v1', model: 'gpt' } as never)
		expect(migrated.notice).toBe('remote-provider-removed')
		expect(migrated.connection.platform).toBe('ollama')
		expect(migrated.tasks.summary.enabled).toBe(false)
	})

	it('keeps a local OpenAI-compatible endpoint', () => {
		const migrated = migrateLegacy({ platform: 'openai', enabled: true, openaiBaseUrl: 'http://127.0.0.1:1234/v1', model: 'local' } as never)
		expect(migrated.notice).toBeNull()
		expect(migrated.connection).toMatchObject({ platform: 'openai', openaiBaseUrl: 'http://127.0.0.1:1234/v1', model: 'local' })
		expect(migrated.tasks.summary.enabled).toBe(true)
	})

	it('modernizes only the placeholder', () => {
		expect(modernizePrompt('a %s b', 'dictation')).toBe('a {text} b')
	})
})

describe('normalizeAiSettings', () => {
	it('fills the assistant block an older config never had', () => {
		const normalized = normalizeAiSettings({ ...DEFAULT_AI, assistant: undefined } as never)
		expect(normalized.assistant).toEqual(DEFAULT_AI.assistant)
		expect(normalized.tasks.summary).toEqual(DEFAULT_AI.tasks.summary)
	})

	it('drops a remote provider and switches both tasks and the assistant off', () => {
		const stored = {
			...DEFAULT_AI,
			connection: { ...DEFAULT_AI.connection, platform: 'claude', claudeApiKey: 'secret' },
			assistant: { enabled: true, provider: 'claude', model: 'claude-x', claudeApiKey: 'secret', maxRequests: 10 },
			tasks: {
				summary: { ...DEFAULT_AI.tasks.summary, enabled: true, autoOnFinish: true },
				dictation: { ...DEFAULT_AI.tasks.dictation, enabled: true },
			},
		}
		const normalized = normalizeAiSettings(stored as never)
		expect(normalized.notice).toBe('remote-provider-removed')
		expect(normalized.connection).toEqual(DEFAULT_AI.connection)
		expect(normalized.assistant).toEqual({ enabled: false, maxRequests: 10, timeoutSeconds: DEFAULT_AI.assistant.timeoutSeconds })
		expect(normalized.tasks.summary.enabled).toBe(false)
		expect(normalized.tasks.summary.autoOnFinish).toBe(false)
		expect(normalized.tasks.dictation.enabled).toBe(false)
	})

	it('leaves a local setup alone when the disabled assistant still names an old remote provider', () => {
		const stored = {
			...DEFAULT_AI,
			connection: { ...DEFAULT_AI.connection, platform: 'ollama', ollamaBaseUrl: 'http://localhost:11434' },
			assistant: { enabled: false, provider: 'claude', model: 'claude-x', claudeApiKey: '', maxRequests: 120 },
			tasks: {
				summary: { ...DEFAULT_AI.tasks.summary, enabled: true },
				dictation: DEFAULT_AI.tasks.dictation,
			},
		}
		const normalized = normalizeAiSettings(stored as never)
		expect(normalized.notice).toBeNull()
		expect(normalized.tasks.summary.enabled).toBe(true)
		expect(normalized.assistant.enabled).toBe(false)
	})

	it('folds a local old assistant connection into the shared one when nothing local is kept', () => {
		const stored = {
			...DEFAULT_AI,
			connection: { ...DEFAULT_AI.connection, platform: 'claude', claudeApiKey: 'secret' },
			assistant: {
				enabled: true,
				provider: 'openai',
				model: 'llama-local',
				openaiBaseUrl: 'http://localhost:1234/v1',
				openaiApiKey: 'optional',
				cliTimeoutSeconds: 12,
				maxRequests: 40,
			},
		}
		const normalized = normalizeAiSettings(stored as never)
		expect(normalized.notice).toBe('remote-provider-removed')
		expect(normalized.connection).toMatchObject({
			platform: 'openai',
			model: 'llama-local',
			openaiBaseUrl: 'http://localhost:1234/v1',
			openaiApiKey: 'optional',
		})
		// The remote connection was in use, so the assistant stays off after the move.
		expect(normalized.assistant).toEqual({ enabled: false, maxRequests: 40, timeoutSeconds: 12 })
	})

	it('keeps a local connection and drops the old per-assistant fields', () => {
		const stored = {
			...DEFAULT_AI,
			assistant: {
				enabled: true,
				provider: 'openai',
				model: 'other',
				openaiBaseUrl: 'http://localhost:11434/v1',
				maxRequests: 30,
				timeoutSeconds: 45,
			},
		}
		const normalized = normalizeAiSettings(stored as never)
		expect(normalized.connection).toEqual(DEFAULT_AI.connection)
		expect(normalized.assistant).toEqual({ enabled: true, maxRequests: 30, timeoutSeconds: 45 })
	})

	it('preserves a migration notice until the person edits the connection', () => {
		const stored = { ...DEFAULT_AI, notice: 'remote-provider-removed' as const }
		expect(normalizeAiSettings(stored).notice).toBe('remote-provider-removed')
	})
})

describe('fillPrompt', () => {
	it('fills every placeholder, and %s for old prompts', () => {
		expect(fillPrompt('{language}: {transcript} / {speakers}', { transcript: 'hi', language: 'Hebrew', speakers: 'A, B' })).toBe('Hebrew: hi / A, B')
		expect(fillPrompt('old %s', { text: 'hi' })).toBe('old hi')
		expect(fillPrompt('{text}', { transcript: 'hi' })).toBe('hi')
	})
})

describe('chunkLines', () => {
	it('keeps one chunk when it fits, splits between lines when it does not', () => {
		const lines = ['one', 'two', 'three']
		expect(chunkLines(lines, '{transcript}', 4096)).toEqual(['one\ntwo\nthree'])
		const long = Array.from({ length: 200 }, (_, index) => `line ${index} ${'x'.repeat(100)}`)
		const chunks = chunkLines(long, '{transcript}', 4096)
		expect(chunks.length).toBeGreaterThan(1)
		expect(chunks.join('\n')).toBe(long.join('\n'))
		const budget = inputBudgetBytes(4096)
		for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(budget)
	})
})

function streamResponse(lines: string[]) {
	const encoder = new TextEncoder()
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const line of lines) controller.enqueue(encoder.encode(line + '\n'))
			controller.close()
		},
	})
	return { ok: true, status: 200, statusText: 'OK', body, text: async () => lines.join('\n'), json: async () => ({}) }
}

const localOpenAi = { ...DEFAULT_AI.connection, platform: 'openai' as const, openaiBaseUrl: 'http://localhost:1234/v1' }

describe('createClient', () => {
	it('streams Ollama NDJSON', async () => {
		fetchMock.mockResolvedValue(streamResponse(['{"response":"Hel"}', '{"response":"lo"}', '{"done":true}']))
		const tokens: string[] = []
		const text = await createClient({ ...DEFAULT_AI.connection, platform: 'ollama' }).stream('p', (token) => tokens.push(token))
		expect(text).toBe('Hello')
		expect(tokens).toEqual(['Hel', 'lo'])
		expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:11434/api/generate')
		expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ stream: true, model: DEFAULT_AI.connection.model })
	})

	it('streams OpenAI-compatible SSE and stops at [DONE]', async () => {
		fetchMock.mockResolvedValue(
			streamResponse(['data: {"choices":[{"delta":{"content":"a"}}]}', '', 'data: {"choices":[{"delta":{"content":"b"}}]}', 'data: [DONE]']),
		)
		const text = await createClient({ ...localOpenAi, openaiApiKey: 'k' }).stream('p', () => {})
		expect(text).toBe('ab')
		expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer k')
	})

	it('uses max_tokens, which every local compatible server knows', async () => {
		fetchMock.mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) })
		await createClient(localOpenAi).ask('p')
		const body = JSON.parse(fetchMock.mock.calls[0][1].body)
		expect(body.max_tokens).toBeGreaterThan(0)
		expect(body).not.toHaveProperty('max_completion_tokens')
	})

	it('keeps instructions apart from the transcript data', async () => {
		fetchMock.mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) })
		await createClient(localOpenAi).ask('hello', { system: 'system instructions', maxTokens: 42 })
		const body = JSON.parse(fetchMock.mock.calls[0][1].body)
		expect(body.messages).toEqual([
			{ role: 'system', content: 'system instructions' },
			{ role: 'user', content: 'hello' },
		])
		expect(body.max_tokens).toBe(42)
	})

	it('refuses a remote OpenAI-compatible endpoint at request time', async () => {
		const remote = { ...localOpenAi, openaiBaseUrl: 'https://api.openai.com/v1' }
		await expect(createClient(remote).ask('p')).rejects.toThrow(LOCAL_ONLY_ERROR)
		expect(fetchMock).not.toHaveBeenCalled()
	})

	it('refuses a remote Ollama endpoint at request time', async () => {
		const remote = { ...DEFAULT_AI.connection, ollamaBaseUrl: 'https://ollama.example.com' }
		await expect(createClient(remote).ask('p')).rejects.toThrow(LOCAL_ONLY_ERROR)
		expect(fetchMock).not.toHaveBeenCalled()
	})

	it('turns an error body into a readable message', async () => {
		fetchMock.mockResolvedValue({ ok: false, status: 401, statusText: 'Unauthorized', text: async () => '{"error":{"message":"bad key"}}' })
		const result = await testConnection(localOpenAi)
		expect(result).toMatchObject({ ok: false, error: 'OpenAI: 401 Unauthorized · bad key' })
	})

	it('reports a working connection with its latency', async () => {
		fetchMock.mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: 'OK' } }] }) })
		const result = await testConnection(localOpenAi)
		expect(result).toMatchObject({ ok: true, reply: 'OK' })
	})

	it('reports a refused remote endpoint through the connection test', async () => {
		const result = await testConnection({ ...localOpenAi, openaiBaseUrl: 'http://192.168.1.10:11434/v1' })
		expect(result).toMatchObject({ ok: false })
		expect(result.ok ? '' : result.error).toContain(LOCAL_ONLY_ERROR)
	})
})

// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Assistant = {
	enabled: boolean
	provider: 'claude' | 'openai' | 'cli'
	model: string
	claudeApiKey: string
	openaiBaseUrl: string
	openaiApiKey: string
	cliCommand: string
	cliArgs: string[]
	cliLocal: boolean
	cliTimeoutSeconds: number
	maxRequests: number
}

const mocks = vi.hoisted(() => ({
	fetch: vi.fn(),
	listen: vi.fn(),
	unlisten: vi.fn(),
	assistant: {
		enabled: false,
		provider: 'claude',
		model: '',
		claudeApiKey: '',
		openaiBaseUrl: 'http://localhost:11434/v1',
		openaiApiKey: '',
		cliCommand: 'claude',
		cliArgs: ['-p'],
		cliLocal: false,
		cliTimeoutSeconds: 30,
		maxRequests: 120,
	} as Assistant,
}))

vi.mock('@tauri-apps/plugin-http', () => ({ fetch: (...args: unknown[]) => mocks.fetch(...args) }))
vi.mock('@tauri-apps/api/event', () => ({ listen: (...args: unknown[]) => mocks.listen(...args) }))
vi.mock('~/providers/preference', () => ({
	usePreferenceProvider: () => ({ ai: { assistant: mocks.assistant } }),
}))

import { useLiveAssistant } from './use-live-assistant'

function Probe({ active, sessionKey }: { active: boolean; sessionKey: string | null }) {
	const live = useLiveAssistant(active, sessionKey)
	return (
		<div data-testid="status" data-remote={String(live.remote)}>
			{live.state.status}:{live.state.hint?.topic ?? ''}
		</div>
	)
}

let onSegment: ((event: { payload: { start: number; stop: number; text: string } }) => void) | null = null

beforeEach(() => {
	mocks.assistant = {
		...mocks.assistant,
		enabled: true,
		provider: 'openai',
		model: 'local',
		openaiBaseUrl: 'http://localhost:11434/v1',
	}
	mocks.fetch.mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: 'TOPIC: the budget\nREPLY: ask about the cap' } }] }) })
	onSegment = null
	mocks.listen.mockImplementation((_event: string, handler: typeof onSegment) => {
		onSegment = handler
		return Promise.resolve(() => mocks.unlisten())
	})
})

afterEach(() => {
	cleanup()
	mocks.fetch.mockReset()
	mocks.listen.mockReset()
	mocks.unlisten.mockReset()
})

describe('the live-assistant hook', () => {
	it('feeds new_segment events into a session and publishes the parsed hint', async () => {
		render(<Probe active sessionKey="job:1" />)
		await waitFor(() => expect(onSegment).not.toBeNull())
		act(() =>
			onSegment?.({
				payload: { start: 0, stop: 100, text: 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen' },
			}),
		)
		await waitFor(() => expect(screen.getByTestId('status').textContent).toContain('ready:the budget'))
		expect(screen.getByTestId('status').dataset.remote).toBe('false')
	})

	it('subscribes again for a new recording session and unsubscribes the old one', async () => {
		const { rerender } = render(<Probe active sessionKey="record:1" />)
		await waitFor(() => expect(mocks.listen).toHaveBeenCalledTimes(1))
		rerender(<Probe active sessionKey="job:2" />)
		await waitFor(() => expect(mocks.listen).toHaveBeenCalledTimes(2))
		expect(mocks.unlisten).toHaveBeenCalledTimes(1)
	})

	it('does not subscribe or request anything when the assistant is off', async () => {
		mocks.assistant = { ...mocks.assistant, enabled: false }
		render(<Probe active sessionKey="job:1" />)
		await waitFor(() => expect(screen.getByTestId('status').textContent).toContain('idle'))
		expect(mocks.listen).not.toHaveBeenCalled()
		expect(mocks.fetch).not.toHaveBeenCalled()
	})
})

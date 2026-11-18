// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_ASSISTANT_STATE } from '~/lib/live-assistant'
import { EMPTY_LIVE_TRANSCRIPT_STATE } from '~/lib/live-transcript'
import { AssistantPanel, type AssistantPanelProps } from './assistant-panel'

function props(patch: Partial<AssistantPanelProps> = {}): AssistantPanelProps {
	return {
		enabled: true,
		onEnabledChange: vi.fn(),
		state: { ...EMPTY_ASSISTANT_STATE, status: 'waiting' },
		providerName: 'llama3',
		issue: null,
		liveModel: {
			status: 'ready',
			model: { id: 'nemotron-3.5-asr-streaming-0.6b', name: 'Nemotron Streaming 3.5' },
			quant: 'Q8_0',
			path: '/models/nemotron.gguf',
			displayName: 'Nemotron Streaming 3.5 · Q8_0',
		} as AssistantPanelProps['liveModel'],
		liveTranscript: EMPTY_LIVE_TRANSCRIPT_STATE,
		recording: true,
		microphone: true,
		systemAudio: true,
		sidesKnown: true,
		open: true,
		onOpenChange: vi.fn(),
		onOpenSettings: vi.fn(),
		...patch,
	}
}

afterEach(cleanup)

describe('the assistant dock', () => {
	it('explains the off state and does not pretend to be listening', () => {
		render(<AssistantPanel {...props({ enabled: false })} />)
		expect(screen.getByRole('complementary').textContent).toContain('Live hints are off')
		expect(screen.queryByText(/Listening for speech/)).toBeNull()
	})

	it('lists the missing setup field and links to settings', async () => {
		const onOpenSettings = vi.fn()
		render(<AssistantPanel {...props({ issue: 'baseUrl', state: { ...EMPTY_ASSISTANT_STATE }, onOpenSettings })} />)
		expect(screen.getByText(/Set up a local model/)).toBeTruthy()
		expect(screen.getByText(/a local endpoint/)).toBeTruthy()
		await userEvent.setup().click(screen.getByRole('button', { name: /Open AI settings/ }))
		expect(onOpenSettings).toHaveBeenCalled()
	})

	it('shows the waiting state', () => {
		render(<AssistantPanel {...props()} />)
		expect(screen.getByText(/Listening for speech/)).toBeTruthy()
	})

	it('shows a loading notice', () => {
		render(<AssistantPanel {...props({ state: { ...EMPTY_ASSISTANT_STATE, status: 'loading' } })} />)
		expect(screen.getByText(/Reading the conversation/)).toBeTruthy()
	})

	it('renders the topic, replies, freshness, provider and request count', () => {
		render(
			<AssistantPanel
				{...props({
					state: {
						status: 'ready',
						hint: { topic: 'the release date', replies: ['ask who owns the migration', 'offer Friday'], question: false },
						error: null,
						refreshedAt: new Date('2026-01-01T10:12:00Z').getTime(),
						lastSpeechAt: new Date('2026-01-01T10:11:40Z').getTime(),
						questionPending: false,
						requests: 4,
					},
				})}
			/>,
		)
		const text = screen.getByRole('complementary').textContent ?? ''
		expect(text).toContain('the release date')
		expect(text).toContain('ask who owns the migration')
		expect(text).toContain('offer Friday')
		expect(text).toContain('llama3')
		expect(text).toContain('4 requests this session')
	})

	it('keeps the last hint and adds a quiet notice when a refresh fails', () => {
		render(
			<AssistantPanel
				{...props({
					state: {
						status: 'error',
						hint: { topic: 'the release date', replies: ['offer Friday'], question: false },
						error: 'provider unreachable',
						refreshedAt: 1,
						lastSpeechAt: null,
						questionPending: false,
						requests: 2,
					},
				})}
			/>,
		)
		expect(screen.getByText('the release date')).toBeTruthy()
		expect(screen.getByText(/Hints are unavailable right now/)).toBeTruthy()
		expect(screen.getByText(/provider unreachable/)).toBeTruthy()
	})

	it('discloses that the session stays on this device', () => {
		render(<AssistantPanel {...props({ providerName: 'llama3' })} />)
		expect(screen.getByText(/on this machine; the session stays on this device/)).toBeTruthy()
	})

	it('names the side that is missing from the recording', () => {
		render(<AssistantPanel {...props({ systemAudio: false })} />)
		expect(screen.getByText(/Select a system-audio output/)).toBeTruthy()
	})

	it('does not guess about sides for a recording another surface started', () => {
		render(<AssistantPanel {...props({ sidesKnown: false, systemAudio: false })} />)
		expect(screen.queryByText(/Select a system-audio output/)).toBeNull()
	})

	it('marks a hint as answering a question addressed to the person', () => {
		render(
			<AssistantPanel
				{...props({
					state: {
						...EMPTY_ASSISTANT_STATE,
						status: 'ready',
						hint: { topic: 'the deck', replies: ['say you will send it'], question: true },
						refreshedAt: 1,
					},
				})}
			/>,
		)
		expect(screen.getByText('Answering a question for you')).toBeTruthy()
	})

	it('disables the toggle and explains the missing streaming model', async () => {
		const onOpenSettings = vi.fn()
		render(
			<AssistantPanel
				{...props({
					liveModel: { status: 'missing', model: { id: 'nemotron-3.5-asr-streaming-0.6b', name: 'Nemotron Streaming 3.5' } } as AssistantPanelProps['liveModel'],
					onOpenSettings,
				})}
			/>,
		)
		const box = screen.getByRole('complementary')
		expect(box.textContent).toContain('Nemotron Streaming 3.5')
		expect(box.textContent).toContain('stays off')
		const toggle = screen.getByRole('switch', { name: /Live hints/ })
		expect((toggle as HTMLButtonElement).disabled).toBe(true)
		await userEvent.setup().click(screen.getByRole('button', { name: /Open AI settings/ }))
		expect(onOpenSettings).toHaveBeenCalled()
	})

	it('shows the last committed speech time even before a hint exists', () => {
		render(<AssistantPanel {...props({ state: { ...EMPTY_ASSISTANT_STATE, status: 'waiting', lastSpeechAt: new Date('2026-01-01T10:00:30Z').getTime() } })} />)
		expect(screen.getByText(/Last speech/)).toBeTruthy()
	})

	it('reports a live transcription failure while the recording continues', () => {
		render(
			<AssistantPanel
				{...props({
					liveTranscript: { ...EMPTY_LIVE_TRANSCRIPT_STATE, status: 'error', error: 'the model is not loaded' },
				})}
			/>,
		)
		expect(screen.getByText(/Live transcription is unavailable/)).toBeTruthy()
		expect(screen.getByText(/the model is not loaded/)).toBeTruthy()
	})

	it('collapses to its header', () => {
		render(<AssistantPanel {...props({ open: false })} />)
		expect(screen.getByRole('complementary').textContent).not.toContain('Listening for speech')
		expect(screen.getByRole('button', { name: /Expand/ })).toBeTruthy()
	})
})

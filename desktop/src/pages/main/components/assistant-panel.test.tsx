// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_ASSISTANT_STATE } from '~/lib/live-assistant'
import { AssistantPanel, type AssistantPanelProps } from './assistant-panel'

function props(patch: Partial<AssistantPanelProps> = {}): AssistantPanelProps {
	return {
		enabled: true,
		onEnabledChange: vi.fn(),
		state: { ...EMPTY_ASSISTANT_STATE, status: 'waiting' },
		providerName: 'llama3',
		remote: false,
		issue: null,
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
		render(<AssistantPanel {...props({ issue: 'claudeKey', state: { ...EMPTY_ASSISTANT_STATE } , onOpenSettings })} />)
		expect(screen.getByText(/Choose a provider/)).toBeTruthy()
		expect(screen.getByText(/an API key/)).toBeTruthy()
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
						hint: { topic: 'the release date', replies: ['ask who owns the migration', 'offer Friday'] },
						error: null,
						refreshedAt: new Date('2026-01-01T10:12:00Z').getTime(),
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
						hint: { topic: 'the release date', replies: ['offer Friday'] },
						error: 'provider unreachable',
						refreshedAt: 1,
						requests: 2,
					},
				})}
			/>,
		)
		expect(screen.getByText('the release date')).toBeTruthy()
		expect(screen.getByText(/Hints are unavailable right now/)).toBeTruthy()
		expect(screen.getByText(/provider unreachable/)).toBeTruthy()
	})

	it('discloses a remote destination and a local one differently', () => {
		const { rerender } = render(<AssistantPanel {...props({ remote: true, providerName: 'Claude' })} />)
		expect(screen.getByText(/Only transcript text is sent to Claude; audio never leaves/)).toBeTruthy()
		rerender(<AssistantPanel {...props({ remote: false, providerName: 'llama3' })} />)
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

	it('collapses to its header', () => {
		render(<AssistantPanel {...props({ open: false })} />)
		expect(screen.getByRole('complementary').textContent).not.toContain('Listening for speech')
		expect(screen.getByRole('button', { name: /Expand/ })).toBeTruthy()
	})
})

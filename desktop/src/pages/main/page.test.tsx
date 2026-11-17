// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MainContent } from './page'

const mocks = vi.hoisted(() => ({
	session: {
		mode: 'working' as 'idle' | 'working' | 'done',
		dragging: false,
		recording: { isRecording: false as boolean, startedAt: null as number | null },
		recordingView: false,
		queue: { jobs: [] as { status: string }[], selectedId: null as string | null, selectJob: vi.fn(), cancelJob: vi.fn() },
	},
}))

vi.mock('./session', () => ({ SessionProvider: ({ children }: { children: unknown }) => children, useSession: () => mocks.session }))
// The panes are not the subject: the switch between them is.
vi.mock('./components/idle-hero', () => ({ default: () => <div>recording-pane</div> }))
vi.mock('./components/session-view', () => ({ default: () => <div>transcript-pane</div> }))
vi.mock('./components/assistant-panel', () => ({ default: () => null }))
vi.mock('./components/recording-banner', async () => {
	const React = await import('react')
	return {
		default: () =>
			mocks.session.recording.isRecording && !mocks.session.recordingView ? React.createElement('div', null, 'recording-banner') : null,
	}
})

afterEach(cleanup)

describe('the recording stays reachable while a transcript is open', () => {
	it('shows the recording pane over a working transcription when asked to return', () => {
		mocks.session.mode = 'working'
		mocks.session.recording.isRecording = true
		mocks.session.recordingView = true
		render(<MainContent />)
		expect(screen.getByText('recording-pane')).toBeTruthy()
		expect(screen.queryByText('transcript-pane')).toBeNull()
	})

	it('keeps the transcript visible with a banner that can return to the recording', () => {
		mocks.session.mode = 'working'
		mocks.session.recording.isRecording = true
		mocks.session.recordingView = false
		render(<MainContent />)
		expect(screen.getByText('transcript-pane')).toBeTruthy()
		expect(screen.getByText('recording-banner')).toBeTruthy()
	})

	it('shows no recording UI once the recording is over', () => {
		mocks.session.mode = 'working'
		mocks.session.recording.isRecording = false
		mocks.session.recordingView = false
		render(<MainContent />)
		expect(screen.getByText('transcript-pane')).toBeTruthy()
		expect(screen.queryByText('recording-banner')).toBeNull()
		expect(screen.queryByText('recording-pane')).toBeNull()
	})
})

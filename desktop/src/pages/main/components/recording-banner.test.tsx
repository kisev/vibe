// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import RecordingBanner from './recording-banner'

const mocks = vi.hoisted(() => ({
	stopRecord: vi.fn(),
	openRecording: vi.fn(),
	session: {
		recording: {
			isRecording: true,
			startedAt: Date.now() - 65_000,
			recordingDevices: [{ name: 'USB Mic' }, { name: 'Line Out' }],
			selectedDevices: [{ name: 'USB Mic' }, { name: 'Line Out' }],
			stopRecord: vi.fn(),
		},
		recordingView: false,
		openRecording: vi.fn(),
	},
}))

vi.mock('../session', () => ({ useSession: () => mocks.session }))

beforeEach(() => {
	mocks.session.recording.isRecording = true
	mocks.session.recordingView = false
	mocks.session.recording.stopRecord = mocks.stopRecord
	mocks.session.openRecording = mocks.openRecording
	mocks.stopRecord.mockClear()
	mocks.openRecording.mockClear()
})

afterEach(cleanup)

describe('the running recording banner', () => {
	it('shows the elapsed time, the captured devices and the track count', () => {
		render(<RecordingBanner />)
		expect(screen.getByRole('timer').textContent).toMatch(/^01:0\d$/)
		expect(screen.getByRole('status').textContent).toContain('USB Mic')
		expect(screen.getByRole('status').textContent).toContain('2 tracks')
	})

	it('returns to the recording status from another view', async () => {
		const user = userEvent.setup()
		render(<RecordingBanner />)
		await user.click(screen.getByRole('button', { name: /Return to recording/i }))
		expect(mocks.openRecording).toHaveBeenCalled()
	})

	it('stops the recording from the banner', async () => {
		const user = userEvent.setup()
		render(<RecordingBanner />)
		await user.click(screen.getByRole('button', { name: /Stop recording/i }))
		expect(mocks.stopRecord).toHaveBeenCalled()
	})

	it('stays out of the way while the recording view itself is open', () => {
		mocks.session.recordingView = true
		const { container } = render(<RecordingBanner />)
		expect(container.firstChild).toBeNull()
	})

	it('disappears when nothing is recording', () => {
		mocks.session.recording.isRecording = false
		const { container } = render(<RecordingBanner />)
		expect(container.firstChild).toBeNull()
	})
})

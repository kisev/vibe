// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { m } from '~/paraglide/messages.js'
import MeetingVideoDialog from './meeting-video-dialog'

const mocks = vi.hoisted(() => ({
	exists: vi.fn(async (_path: string) => true),
}))

vi.mock('@tauri-apps/api/core', () => ({
	convertFileSrc: (path: string) => `asset://${path}`,
}))
vi.mock('@tauri-apps/plugin-fs', () => ({ exists: mocks.exists }))

beforeEach(() => {
	mocks.exists.mockReset().mockResolvedValue(true)
})
afterEach(cleanup)

describe('meeting video dialog', () => {
	it('plays the recorded file with controls', async () => {
		render(<MeetingVideoDialog open onOpenChange={() => {}} videoPath="/projects/Meeting/video.mp4" />)

		await waitFor(() => expect(document.querySelector('video')).not.toBeNull())
		const video = document.querySelector('video')!
		expect(video.getAttribute('src')).toBe('asset:///projects/Meeting/video.mp4')
		expect(video.controls).toBe(true)
		expect(screen.getByText(m.videoPlayerTitle())).toBeDefined()
	})

	it('says the file is missing when it was moved or deleted', async () => {
		mocks.exists.mockResolvedValue(false)
		render(<MeetingVideoDialog open onOpenChange={() => {}} videoPath="/projects/Meeting/video.mp4" />)

		expect(await screen.findByText(m.videoFileMissing())).toBeDefined()
		expect(document.querySelector('video')).toBeNull()
	})

	it('shows the same clear state for a meeting index without a video', async () => {
		render(<MeetingVideoDialog open onOpenChange={() => {}} videoPath={null} />)

		expect(await screen.findByText(m.videoFileMissing())).toBeDefined()
		expect(mocks.exists).not.toHaveBeenCalled()
	})
})

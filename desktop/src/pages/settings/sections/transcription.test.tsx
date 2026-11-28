// @vitest-environment jsdom
//
// Pins the delete-all row of the transcript-variants spec: the sweep releases the app's own
// playback holds for every meeting folder before it removes anything, and a failed removal
// is named while the successful ones still report their count.
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '~/components/ui/tooltip'
import { m } from '~/paraglide/messages.js'
import { toast } from 'sonner'
import { TranscriptionSection } from './transcription'
import type { SettingsViewModel } from './shared'

const mocks = vi.hoisted(() => ({
	deleteAllMeetings: vi.fn(),
	listMeetings: vi.fn(),
	releasePlaybackHolds: vi.fn(),
}))

const meetings = [
	{ folder: '/projects/morning' },
	{ folder: '/projects/standup' },
]

vi.mock('~/lib/meeting-store', () => ({
	deleteAllMeetings: (path: string | null) => mocks.deleteAllMeetings(path),
	listMeetings: (path: string | null) => mocks.listMeetings(path),
}))
vi.mock('~/lib/transcripts-store', () => ({
	releasePlaybackHolds: (folder: string) => mocks.releasePlaybackHolds(folder),
	notifyTranscriptsChanged: () => {},
	TRANSCRIPTS_CHANGED_EVENT: 'vibe:transcripts-changed',
	// No real wait in tests: the release ordering, not the settle duration, is what is pinned.
	PLAYBACK_RELEASE_SETTLE_MS: 0,
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ ask: async () => true }))
vi.mock('~/components/language-input', () => ({ default: () => <div data-testid="language-input" /> }))

beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false
	Element.prototype.releasePointerCapture ??= () => {}
	Element.prototype.setPointerCapture ??= () => {}
	Element.prototype.scrollIntoView ??= () => {}
})

afterEach(() => {
	cleanup()
	mocks.deleteAllMeetings.mockReset()
	mocks.listMeetings.mockReset()
	mocks.releasePlaybackHolds.mockReset()
	vi.mocked(toast.success).mockClear()
	vi.mocked(toast.error).mockClear()
})

function renderSection() {
	mocks.listMeetings.mockResolvedValue(meetings)
	render(
		<TooltipProvider>
			<TranscriptionSection
				vm={
					{
						defaultProjectsPath: '/projects',
						preference: { projectsPath: '/projects', autoExport: { enabled: false } },
					} as unknown as SettingsViewModel
				}
				onOpenAutoExport={() => {}}
			/>
		</TooltipProvider>,
	)
}

describe('delete all projects', () => {
	it('releases every meeting playback hold before the sweep removes anything', async () => {
		const user = userEvent.setup()
		renderSection()
		mocks.deleteAllMeetings.mockResolvedValue({ deleted: 2, failed: 0 })
		// The count hint renders once the listing resolves — the row is clickable then.
		const row = await screen.findByText(m.deleteAllProjectsInfo({ count: '2' }))
		await user.click(row)

		await waitFor(() => expect(mocks.deleteAllMeetings).toHaveBeenCalledWith('/projects'))
		const folders = mocks.releasePlaybackHolds.mock.calls.map(([folder]) => folder)
		expect(folders).toEqual(['/projects/morning', '/projects/standup'])
		// Every release happened before the sweep started, not after a failure woke it up.
		for (const order of mocks.releasePlaybackHolds.mock.invocationCallOrder) {
			expect(order).toBeLessThan(mocks.deleteAllMeetings.mock.invocationCallOrder[0]!)
		}
		expect(toast.success).toHaveBeenCalledWith(m.deleteAllProjectsDone({ count: '2' }))
		expect(toast.error).not.toHaveBeenCalled()
	})

	it('names a failed removal while the successful ones still report their count', async () => {
		const user = userEvent.setup()
		renderSection()
		mocks.deleteAllMeetings.mockResolvedValue({ deleted: 1, failed: 1 })
		const row = await screen.findByText(m.deleteAllProjectsInfo({ count: '2' }))

		await user.click(row)

		await waitFor(() => expect(toast.error).toHaveBeenCalledWith(m.deleteAllProjectsFailed({ count: '1' })))
		expect(toast.success).toHaveBeenCalledWith(m.deleteAllProjectsDone({ count: '1' }))
	})
})

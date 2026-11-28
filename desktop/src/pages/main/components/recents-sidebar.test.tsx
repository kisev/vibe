// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { m } from '~/paraglide/messages.js'
import { PLAYBACK_RELEASE_EVENT, TRANSCRIPTS_CHANGED_EVENT } from '~/lib/transcripts-store'
import type { MeetingEntry } from '~/lib/meeting-store'
import { RecentRow } from './recents-sidebar'

const ask = vi.hoisted(() => vi.fn(async () => false))
const toastError = vi.hoisted(() => vi.fn())
const deleteMeeting = vi.hoisted(() => vi.fn(async (_folder: string) => true))
const deleteMeetingVariant = vi.hoisted(() => vi.fn(async (_folder: string, _variantId: string) => true))
const queue = vi.hoisted(() => ({
	jobs: [] as { id: string; meeting?: { folder: string } }[],
	deleteVariant: vi.fn(async () => true),
}))

vi.mock('../session', () => ({
	useSession: () => ({
		queue,
		preference: { modelPath: '/models/medium.bin', modelOptions: { lang: 'en' } },
	}),
}))
vi.mock('@tauri-apps/plugin-dialog', () => ({ ask }))
vi.mock('sonner', () => ({ toast: { error: toastError } }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => undefined) }))
vi.mock('@tauri-apps/plugin-fs', () => ({ exists: vi.fn(async () => true) }))
vi.mock('~/lib/meeting-store', () => ({
	deleteMeeting,
	deleteMeetingVariant,
	listMeetings: vi.fn(async () => []),
	meetingMediaPath: vi.fn(async () => null),
	readMeetingVariant: vi.fn(async () => null),
	renameMeeting: vi.fn(async () => null),
	resolveMeetingVariantAudio: vi.fn(async () => null),
	variantRecordPath: vi.fn(async () => ''),
	variantsWithAvailability: vi.fn(async (_folder: string, variants: unknown[]) => variants),
}))
vi.mock('~/providers/preference', () => ({
	usePreferenceProvider: () => ({
		modelPath: '/models/medium.bin',
		modelMetadata: null,
		modelOptions: { lang: 'en' },
		displayLanguage: 'en',
		recentLanguages: [] as { code: string; ts: number }[],
		setModelOptions: vi.fn(),
		setRecentLanguages: vi.fn(),
		modelDisplayNames: {},
	}),
}))
vi.mock('~/providers/model-gates', () => ({
	useModelGates: () => ({ toggleDiarization: vi.fn(), toggleStableTimestamps: vi.fn() }),
}))
vi.mock('~/providers/updater', async () => {
	const { createContext } = await import('react')
	return { UpdaterContext: createContext({ updateApp: vi.fn(), availableUpdate: null }) }
})
vi.mock('~/components/layout', () => ({ TOGGLE_SIDEBAR_EVENT: 'vibe:toggle-sidebar' }))
vi.mock('~/lib/model', () => ({
	modelDisplayName: (_names: Record<string, string>, path: string) => path,
	hidesStableTimestamps: () => false,
}))

beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false
	Element.prototype.releasePointerCapture ??= () => {}
	Element.prototype.setPointerCapture ??= () => {}
	Element.prototype.scrollIntoView ??= () => {}
})

beforeEach(() => {
	ask.mockReset().mockResolvedValue(false)
	deleteMeeting.mockReset().mockResolvedValue(true)
	deleteMeetingVariant.mockReset().mockResolvedValue(true)
	queue.jobs = []
	queue.deleteVariant.mockReset().mockResolvedValue(true)
	toastError.mockClear()
})

afterEach(cleanup)

const folder = '/projects/Standup-20260826-102030'

function entry(overrides: Partial<MeetingEntry> = {}): MeetingEntry {
	return {
		id: 'meeting-1',
		name: 'Standup',
		folder,
		sourcePath: '/user/standup.mp3',
		captureDate: new Date(2026, 7, 26),
		createdAt: new Date(2026, 7, 26, 10, 20, 30),
		activeVariantId: 'v2',
		variants: [
			{ id: 'v1', createdAt: '2026-07-04T10:00:00.000Z', modelPath: '/models/small.bin', file: 'v1.vibe.json' },
			{ id: 'v2', createdAt: '2026-07-05T10:00:00.000Z', modelPath: '/models/medium.bin', file: 'v2.vibe.json' },
		],
		...overrides,
	}
}

/** The row plus the callbacks its parent hands it, and a listener for the store-change event. */
function renderRow(e: MeetingEntry = entry()) {
	const onDeleted = vi.fn()
	const changed = vi.fn()
	window.addEventListener(TRANSCRIPTS_CHANGED_EVENT, changed)
	const view = render(<RecentRow entry={e} active={false} onOpen={vi.fn()} onDeleted={onDeleted} onRenamed={vi.fn()} />)
	return { onDeleted, changed, ...view }
}

async function openMenu(user: ReturnType<typeof userEvent.setup>) {
	await user.click(screen.getByRole('button', { name: m.transcriptActions() }))
}

describe('the row menu offers the two deletions the dialogs promise', () => {
	it('separates deleting the transcription from deleting the meeting', async () => {
		const user = userEvent.setup()
		renderRow()

		await openMenu(user)

		expect(screen.getByRole('menuitem', { name: m.deleteTranscription() })).toBeTruthy()
		expect(screen.getByRole('menuitem', { name: m.deleteMeeting() })).toBeTruthy()
	})

	it('disables the transcription delete when the meeting has no transcriptions left', async () => {
		const user = userEvent.setup()
		renderRow(entry({ variants: [], activeVariantId: '' }))

		await openMenu(user)

		const item = screen.getByRole('menuitem', { name: m.deleteTranscription() })
		expect(item.getAttribute('aria-disabled')).toBe('true')
		expect(screen.getByRole('menuitem', { name: m.deleteMeeting() }).getAttribute('aria-disabled')).toBeNull()
	})
})

describe('deleting one transcription keeps the meeting', () => {
	it('confirms by name and removes the active variant from the store', async () => {
		const user = userEvent.setup()
		const { onDeleted, changed } = renderRow()
		ask.mockResolvedValue(true)
		const releases: string[] = []
		const onRelease = (event: Event) => releases.push((event as CustomEvent<{ folder?: string }>).detail?.folder ?? '')
		window.addEventListener(PLAYBACK_RELEASE_EVENT, onRelease)

		await openMenu(user)
		await user.click(screen.getByRole('menuitem', { name: m.deleteTranscription() }))

		expect(ask).toHaveBeenCalledWith(m.deleteTranscriptionBody({ name: 'Standup' }), {
			title: m.deleteTranscription(),
			kind: 'warning',
		})
		await waitFor(() => expect(deleteMeetingVariant).toHaveBeenCalledWith(folder, 'v2'))
		// A variant removal deletes only the record file — the meeting's media stays, so the
		// playback of the still-open meeting must not be torn down.
		expect(releases).toEqual([])
		window.removeEventListener(PLAYBACK_RELEASE_EVENT, onRelease)
		expect(deleteMeeting).not.toHaveBeenCalled()
		await waitFor(() => expect(onDeleted).toHaveBeenCalled())
		expect(changed).toHaveBeenCalled()
	})

	it('deletes through the open job when the meeting is open in the session', async () => {
		const user = userEvent.setup()
		queue.jobs = [{ id: 'job-1', meeting: { folder } }]
		const { onDeleted } = renderRow()
		ask.mockResolvedValue(true)

		await openMenu(user)
		await user.click(screen.getByRole('menuitem', { name: m.deleteTranscription() }))

		await waitFor(() => expect(queue.deleteVariant).toHaveBeenCalledWith('job-1', 'v2'))
		expect(deleteMeetingVariant).not.toHaveBeenCalled()
		await waitFor(() => expect(onDeleted).toHaveBeenCalled())
	})

	it('names the failure and keeps the row when the removal is refused', async () => {
		const user = userEvent.setup()
		const { onDeleted, changed } = renderRow()
		ask.mockResolvedValue(true)
		deleteMeetingVariant.mockResolvedValue(false)

		await openMenu(user)
		await user.click(screen.getByRole('menuitem', { name: m.deleteTranscription() }))

		await waitFor(() =>
			expect(toastError).toHaveBeenCalledWith(
				m.deleteTranscriptionFailed({ name: 'Standup' }),
				expect.objectContaining({ description: m.deleteFailedInUse() }),
			),
		)
		expect(onDeleted).not.toHaveBeenCalled()
		expect(changed).not.toHaveBeenCalled()
	})
})

describe('deleting the meeting removes it with its media', () => {
	it('confirms by name and removes the whole folder', async () => {
		const user = userEvent.setup()
		const { onDeleted, changed } = renderRow()
		ask.mockResolvedValue(true)

		await openMenu(user)
		await user.click(screen.getByRole('menuitem', { name: m.deleteMeeting() }))

		expect(ask).toHaveBeenCalledWith(m.deleteMeetingBody({ name: 'Standup' }), {
			title: m.deleteMeeting(),
			kind: 'warning',
		})
		await waitFor(() => expect(deleteMeeting).toHaveBeenCalledWith(folder))
		expect(deleteMeetingVariant).not.toHaveBeenCalled()
		await waitFor(() => expect(onDeleted).toHaveBeenCalled())
		expect(changed).toHaveBeenCalled()
	})

	it('titles the delete of a recording without transcriptions as deleting the recording', async () => {
		const user = userEvent.setup()
		renderRow(entry({ variants: [], activeVariantId: '' }))
		ask.mockResolvedValue(true)

		await openMenu(user)
		await user.click(screen.getByRole('menuitem', { name: m.deleteMeeting() }))

		expect(ask).toHaveBeenCalledWith(m.deleteMeetingBody({ name: 'Standup' }), {
			title: m.deleteRecording(),
			kind: 'warning',
		})
	})

	it('names the failure and keeps the row when the removal is refused', async () => {
		const user = userEvent.setup()
		const { onDeleted, changed } = renderRow()
		ask.mockResolvedValue(true)
		deleteMeeting.mockResolvedValue(false)

		await openMenu(user)
		await user.click(screen.getByRole('menuitem', { name: m.deleteMeeting() }))

		await waitFor(() =>
			expect(toastError).toHaveBeenCalledWith(
				m.deleteMeetingFailed({ name: 'Standup' }),
				expect.objectContaining({ description: m.deleteFailedInUse() }),
			),
		)
		expect(onDeleted).not.toHaveBeenCalled()
		expect(changed).not.toHaveBeenCalled()
	})

	it('releases playback before removing and retries the removal once when the file is locked', async () => {
		const user = userEvent.setup()
		const { changed } = renderRow()
		ask.mockResolvedValue(true)
		const order: string[] = []
		const onRelease = (event: Event) => order.push(`release:${(event as CustomEvent<{ folder?: string }>).detail?.folder}`)
		window.addEventListener(PLAYBACK_RELEASE_EVENT, onRelease)
		// The first removal hits the still-open handle; the second runs after the release landed.
		deleteMeeting.mockImplementation(async () => {
			order.push('remove')
			return order.filter((step) => step === 'remove').length > 1
		})

		await openMenu(user)
		await user.click(screen.getByRole('menuitem', { name: m.deleteMeeting() }))

		await waitFor(() => expect(order).toEqual([`release:${folder}`, 'remove', `release:${folder}`, 'remove']), { timeout: 4000 })
		expect(changed).toHaveBeenCalled()
		window.removeEventListener(PLAYBACK_RELEASE_EVENT, onRelease)
	})
})

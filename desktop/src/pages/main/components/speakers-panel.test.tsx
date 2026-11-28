// @vitest-environment jsdom

import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { m } from '~/paraglide/messages.js'
import type { SpeakerMemory } from '~/lib/speaker-memory'
import { encodeEmbedding, type SpeakerProfile } from '~/lib/speaker-profiles'
import { PLAYBACK_RELEASE_EVENT } from '~/lib/transcripts-store'
import type { Segment } from '~/lib/transcript'
import { SpeakersPanel } from './speakers-panel'

const existsMock = vi.hoisted(() => vi.fn(async (_path: string) => true))
vi.mock('@tauri-apps/plugin-fs', () => ({ exists: existsMock }))

beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false
	Element.prototype.releasePointerCapture ??= () => {}
	Element.prototype.setPointerCapture ??= () => {}
	Element.prototype.scrollIntoView ??= () => {}
})

afterEach(cleanup)

function profile(id: string, name: string): SpeakerProfile {
	return {
		id,
		name,
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		samples: [{ ...encodeEmbedding([1, 0, 0]), recordedAt: '2026-01-01T00:00:00.000Z' }],
	}
}

const profiles = [profile('a', 'Анна'), profile('b', 'Boris')]

function memory(entries: SpeakerMemory): SpeakerMemory {
	return entries
}

/** Times are centiseconds; `seconds` keeps the fixtures readable. */
function line(speaker: number, start: number, stop: number): Segment {
	return { speaker, start: start * 100, stop: stop * 100, text: 'x' }
}

function renderPanel(props: Partial<React.ComponentProps<typeof SpeakersPanel>> = {}) {
	const handlers = {
		onAccept: vi.fn(),
		onReject: vi.fn(),
		onRename: vi.fn(),
		onChooseProfile: vi.fn(),
		onRemember: vi.fn(() => true),
		onMerge: vi.fn(),
		onReset: vi.fn(),
	}
	const view = render(<SpeakersPanel open onOpenChange={() => {}} speakers={[1]} profiles={profiles} editable {...handlers} {...props} />)
	return { ...view, ...handlers }
}

describe('speakers panel states', () => {
	it('shows a recognized match with its confidence and candidates', () => {
		renderPanel({
			speakerNames: { 1: 'Анна' },
			memory: memory({
				1: {
					confidence: 92,
					band: 75,
					state: 'auto',
					profileId: 'a',
					profileName: 'Анна',
					runnerUp: { profileId: 'b', name: 'Boris', confidence: 40 },
				},
			}),
		})
		expect(screen.getAllByText('Анна').length).toBeGreaterThan(0)
		expect(screen.getByText(m.speakerRecognized())).toBeTruthy()
		expect(screen.getByText('92% confidence · probably')).toBeTruthy()
		expect(screen.getByText(/Boris/)).toBeTruthy()
		expect(screen.queryByText(m.speakerCouldNotDetermine())).toBeNull()
	})

	it('marks a pending confirmation and accepts it', async () => {
		const { onAccept } = renderPanel({
			speakerNames: { 1: 'Анна' },
			memory: memory({ 1: { confidence: 60, band: 50, state: 'confirm', profileId: 'a', profileName: 'Анна' } }),
		})
		expect(screen.getByText(m.speakerUnconfirmed())).toBeTruthy()
		await userEvent.click(screen.getByRole('button', { name: m.speakerAccept() }))
		expect(onAccept).toHaveBeenCalledWith(1)
	})

	it('shows an undetermined speaker without a proposal to reject', () => {
		renderPanel({ memory: memory({ 1: { confidence: 12, band: 0, state: 'undetermined' } }) })
		expect(screen.getByText(m.speakerCouldNotDetermine())).toBeTruthy()
		expect(screen.queryByRole('button', { name: m.speakerReject() })).toBeNull()
		expect(screen.getByText(m.speakerPickProfile())).toBeTruthy()
	})

	it('marks a name the user typed as their own', () => {
		renderPanel({
			speakerNames: { 1: 'Мария' },
			memory: memory({ 1: { confidence: 80, band: 75, state: 'overridden' } }),
		})
		expect(screen.getByText('Мария')).toBeTruthy()
		expect(screen.getByText(m.speakerNamedByYou())).toBeTruthy()
	})

	it('rejects and renames through the row actions', async () => {
		const { onReject, onRename } = renderPanel({
			speakerNames: { 1: 'Анна' },
			memory: memory({ 1: { confidence: 90, band: 75, state: 'auto', profileId: 'a', profileName: 'Анна' } }),
		})
		await userEvent.click(screen.getByRole('button', { name: m.speakerReject() }))
		expect(onReject).toHaveBeenCalledWith(1)

		const input = screen.getByLabelText(m.renameSpeaker())
		await userEvent.clear(input)
		await userEvent.type(input, 'Мария')
		await userEvent.click(screen.getByRole('button', { name: m.renameSpeaker() }))
		expect(onRename).toHaveBeenCalledWith(1, 'Мария')
	})

	it('offers to add a matched voice to its profile', async () => {
		const { onRemember } = renderPanel({
			speakerNames: { 1: 'Анна' },
			memory: memory({ 1: { confidence: 90, band: 75, state: 'auto', profileId: 'a', profileName: 'Анна' } }),
		})
		expect(screen.queryByRole('button', { name: m.speakerRemember() })).toBeNull()
		await userEvent.click(screen.getByRole('button', { name: m.speakerRememberAdd() }))
		expect(onRemember).toHaveBeenCalledWith(1)
	})

	it('offers to remember a voice that no profile matched', async () => {
		const { onRemember } = renderPanel({
			speakerNames: { 1: 'Мария' },
			memory: memory({ 1: { confidence: 0, band: 0, state: 'overridden' } }),
		})
		await userEvent.click(screen.getByRole('button', { name: m.speakerRemember() }))
		expect(onRemember).toHaveBeenCalledWith(1)
	})

	it('shows that a voice is already in the profile instead of offering it again', () => {
		renderPanel({
			speakerNames: { 1: 'Анна' },
			memory: memory({
				1: { confidence: 90, band: 75, state: 'auto', profileId: 'a', profileName: 'Анна', remembered: true },
			}),
		})
		expect(screen.getByText(m.speakerRememberedState())).toBeTruthy()
		expect(screen.queryByRole('button', { name: m.speakerRememberAdd() })).toBeNull()
		expect(screen.queryByRole('button', { name: m.speakerRemember() })).toBeNull()
	})

	it('does not show a match confidence for a name the user typed', () => {
		renderPanel({
			speakerNames: { 1: 'Мария' },
			memory: memory({ 1: { confidence: 41, band: 25, state: 'overridden', profileName: 'Мария' } }),
		})
		expect(screen.getByText('Мария')).toBeTruthy()
		expect(screen.queryByText(/41%/)).toBeNull()
		expect(screen.queryByText(new RegExp(m.speakerCandidates()))).toBeNull()
	})

	it('offers to merge two speakers that matched the same profile', async () => {
		const { onMerge } = renderPanel({
			speakers: [1, 2],
			speakerNames: { 1: 'Анна', 2: 'Анна' },
			memory: memory({
				1: { confidence: 92, band: 75, state: 'auto', profileId: 'a', profileName: 'Анна' },
				2: { confidence: 84, band: 75, state: 'auto', profileId: 'a', profileName: 'Анна' },
			}),
		})
		await userEvent.click(screen.getByRole('button', { name: m.speakerMergeInto({ name: 'Анна' }) }))
		expect(onMerge).toHaveBeenCalledWith(2, 1)
	})

	it('does not offer a merge when the two speakers matched different profiles', () => {
		renderPanel({
			speakers: [1, 2],
			speakerNames: { 1: 'Анна', 2: 'Boris' },
			memory: memory({
				1: { confidence: 92, band: 75, state: 'auto', profileId: 'a', profileName: 'Анна' },
				2: { confidence: 88, band: 75, state: 'auto', profileId: 'b', profileName: 'Boris' },
			}),
		})
		expect(screen.queryByRole('button', { name: m.speakerMergeInto({ name: 'Анна' }) })).toBeNull()
		expect(screen.queryByRole('button', { name: m.speakerMergeInto({ name: 'Boris' }) })).toBeNull()
	})

	it('keeps a single-speaker transcript usable', () => {
		renderPanel({ speakerNames: { 1: 'Анна' } })
		expect(screen.getByText(m.speakersSingleSpeaker())).toBeTruthy()
		expect(screen.getByText('Анна')).toBeTruthy()
	})
})

describe('excerpt playback', () => {
	/** A fake element with real events, so range playback can be driven from the test. */
	function fakeAudioFactory() {
		interface FakeAudio {
			src: string
			currentTime: number
			duration: number
			play: ReturnType<typeof vi.fn>
			pause: ReturnType<typeof vi.fn>
			/** Fire one of the events the player listens to. */
			dispatch: (type: 'timeupdate' | 'loadedmetadata') => void
		}
		const created: FakeAudio[] = []
		const createAudio = (src: string) => {
			const target = new EventTarget()
			const audio = {
				src,
				paused: false,
				currentTime: 0,
				duration: Number.NaN,
				play: vi.fn(async () => {}),
				pause: vi.fn(() => {}),
				removeAttribute: vi.fn(function (this: { src: string }, name: string) {
					if (name === 'src') this.src = ''
				}),
				load: vi.fn(() => {}),
				addEventListener: target.addEventListener.bind(target),
				removeEventListener: target.removeEventListener.bind(target),
				dispatch: (type: string) => target.dispatchEvent(new Event(type)),
			}
			created.push(audio as unknown as FakeAudio)
			return audio as unknown as HTMLAudioElement
		}
		return { created, createAudio }
	}

	const spans = [line(1, 0, 4), line(1, 4, 20)]
	const withSpan = {
		segments: spans,
		mediaPath: '/media/meeting/audio.wav',
	}

	it('plays one excerpt at a time and stops it', async () => {
		const { created, createAudio } = fakeAudioFactory()
		renderPanel({
			speakers: [1, 2],
			speakerNames: { 1: 'Анна', 2: 'Boris' },
			memory: memory({
				1: { confidence: 90, band: 75, state: 'auto', excerpt: '/tmp/excerpt-1.wav' },
				2: { confidence: 90, band: 75, state: 'auto', excerpt: '/tmp/excerpt-2.wav' },
			}),
			createAudio,
		})

		await userEvent.click(screen.getAllByRole('button', { name: m.speakerPlayExcerpt() })[0])
		expect(created).toHaveLength(1)
		expect(created[0].play).toHaveBeenCalledTimes(1)

		await userEvent.click(screen.getAllByRole('button', { name: m.speakerPlayExcerpt() })[0])
		expect(created[0].pause).toHaveBeenCalled()
		expect(created).toHaveLength(2)
		expect(created[1].play).toHaveBeenCalledTimes(1)

		await userEvent.click(screen.getByRole('button', { name: m.speakerStopExcerpt() }))
		expect(created[1].pause).toHaveBeenCalled()
	})

	it('plays a speaker’s span of the media copy and stops at the end bound', async () => {
		const { created, createAudio } = fakeAudioFactory()
		renderPanel({
			speakers: [1],
			speakerNames: { 1: 'Анна' },
			memory: memory({ 1: { confidence: 90, band: 75, state: 'auto' } }),
			...withSpan,
			hydrated: true,
			createAudio,
		})

		await userEvent.click(screen.getByRole('button', { name: m.speakerPlayExcerpt() }))
		expect(created).toHaveLength(1)
		expect(created[0].src).toBe('/media/meeting/audio.wav')
		// The 0–20 s run clips to the 15 s window, and playback starts at the run's start.
		expect(created[0].currentTime).toBe(0)

		act(() => {
			created[0].dispatch('loadedmetadata')
			created[0].currentTime = 14.9
			created[0].dispatch('timeupdate')
		})
		expect(created[0].pause).not.toHaveBeenCalled()

		act(() => {
			created[0].currentTime = 15
			created[0].dispatch('timeupdate')
		})
		expect(created[0].pause).toHaveBeenCalled()
		expect(screen.getByRole('button', { name: m.speakerPlayExcerpt() })).toBeTruthy()
	})

	it('seeks to the span’s start when the run does not begin at zero', async () => {
		const { created, createAudio } = fakeAudioFactory()
		renderPanel({
			speakers: [1],
			segments: [line(1, 5, 40)],
			mediaPath: '/media/meeting/audio.wav',
			memory: memory({ 1: { confidence: 90, band: 75, state: 'auto' } }),
			createAudio,
		})

		await userEvent.click(screen.getByRole('button', { name: m.speakerPlayExcerpt() }))
		expect(created[0].currentTime).toBe(5)
	})

	it('clamps the end bound to the media duration', async () => {
		const { created, createAudio } = fakeAudioFactory()
		renderPanel({
			speakers: [1],
			segments: [line(1, 0, 20)],
			mediaPath: '/media/meeting/audio.wav',
			memory: memory({ 1: { confidence: 90, band: 75, state: 'auto' } }),
			createAudio,
		})

		await userEvent.click(screen.getByRole('button', { name: m.speakerPlayExcerpt() }))
		act(() => {
			created[0].duration = 10
			created[0].dispatch('loadedmetadata')
			created[0].currentTime = 10
			created[0].dispatch('timeupdate')
		})
		expect(created[0].pause).toHaveBeenCalled()
	})

	it('falls back to the excerpt WAV of a just-finished job with no media path', async () => {
		const { created, createAudio } = fakeAudioFactory()
		renderPanel({
			speakers: [1],
			memory: memory({ 1: { confidence: 90, band: 75, state: 'auto', excerpt: '/tmp/excerpt-1.wav' } }),
			createAudio,
		})

		await userEvent.click(screen.getByRole('button', { name: m.speakerPlayExcerpt() }))
		expect(created).toHaveLength(1)
		expect(created[0].src).toBe('/tmp/excerpt-1.wav')
	})

	it('stops and releases the excerpt when the meeting is being deleted', async () => {
		const { created, createAudio } = fakeAudioFactory()
		renderPanel({
			speakers: [1],
			speakerNames: { 1: 'Анна' },
			memory: memory({ 1: { confidence: 90, band: 75, state: 'auto' } }),
			...withSpan,
			hydrated: true,
			meetingFolder: '/media/meeting',
			createAudio,
		})

		await userEvent.click(screen.getByRole('button', { name: m.speakerPlayExcerpt() }))
		expect(created).toHaveLength(1)

		act(() => {
			window.dispatchEvent(new CustomEvent(PLAYBACK_RELEASE_EVENT, { detail: { folder: '/media/meeting' } }))
		})

		// The excerpt's file — the media copy it played from — is let go of before the removal.
		expect(created[0].pause).toHaveBeenCalled()
		expect(created[0].src).toBe('')
		expect(screen.getByRole('button', { name: m.speakerPlayExcerpt() })).toBeTruthy()
	})

	it('keeps the excerpt playing when another meeting is deleted', async () => {
		const { created, createAudio } = fakeAudioFactory()
		renderPanel({
			speakers: [1],
			speakerNames: { 1: 'Анна' },
			memory: memory({ 1: { confidence: 90, band: 75, state: 'auto' } }),
			...withSpan,
			hydrated: true,
			meetingFolder: '/media/meeting',
			createAudio,
		})

		await userEvent.click(screen.getByRole('button', { name: m.speakerPlayExcerpt() }))

		act(() => {
			window.dispatchEvent(new CustomEvent(PLAYBACK_RELEASE_EVENT, { detail: { folder: '/media/other' } }))
		})

		expect(created[0].pause).not.toHaveBeenCalled()
		expect(screen.getByRole('button', { name: m.speakerStopExcerpt() })).toBeTruthy()
	})

	it('disables play when the speaker has no usable span or excerpt', () => {
		renderPanel({ memory: memory({ 1: { confidence: 0, band: 0, state: 'undetermined' } }) })
		const button = screen.getByRole('button', { name: m.speakerExcerptUnavailable() })
		expect((button as HTMLButtonElement).disabled).toBe(true)
	})

	it('plays a hydrated record from the media copy without touching the temp folder', async () => {
		existsMock.mockClear()
		const { created, createAudio } = fakeAudioFactory()
		renderPanel({
			speakers: [1],
			speakerNames: { 1: 'Анна' },
			memory: memory({ 1: { confidence: 90, band: 75, state: 'auto', excerpt: '/tmp/excerpt-1.wav' } }),
			...withSpan,
			hydrated: true,
			createAudio,
		})

		await userEvent.click(screen.getByRole('button', { name: m.speakerPlayExcerpt() }))
		expect(created[0].src).toBe('/media/meeting/audio.wav')
		expect(existsMock).toHaveBeenCalledTimes(1)
		expect(existsMock).toHaveBeenCalledWith('/media/meeting/audio.wav')
	})

	it('keeps play working when the stored excerpt paths are gone', async () => {
		existsMock.mockClear()
		existsMock.mockImplementation(async (path: string) => !path.startsWith('/tmp'))
		const { created, createAudio } = fakeAudioFactory()
		renderPanel({
			speakers: [1],
			speakerNames: { 1: 'Анна' },
			memory: memory({ 1: { confidence: 90, band: 75, state: 'auto', excerpt: '/tmp/excerpt-1.wav' } }),
			...withSpan,
			hydrated: true,
			createAudio,
		})

		const button = screen.getByRole('button', { name: m.speakerPlayExcerpt() })
		expect((button as HTMLButtonElement).disabled).toBe(false)
		await userEvent.click(button)
		expect(created[0].src).toBe('/media/meeting/audio.wav')
	})

	it('falls back to the media copy for an in-session job whose excerpts were pruned', async () => {
		existsMock.mockClear()
		existsMock.mockImplementation(async (path: string) => !path.startsWith('/tmp'))
		const { created, createAudio } = fakeAudioFactory()
		renderPanel({
			speakers: [1],
			speakerNames: { 1: 'Анна' },
			memory: memory({ 1: { confidence: 90, band: 75, state: 'auto', excerpt: '/tmp/excerpt-1.wav' } }),
			...withSpan,
			createAudio,
		})

		await userEvent.click(screen.getByRole('button', { name: m.speakerPlayExcerpt() }))
		expect(created[0].src).toBe('/media/meeting/audio.wav')
	})
})

describe('the confirmation lifecycle', () => {
	const confirmedMemory: SpeakerMemory = {
		1: { confidence: 92, band: 75, state: 'accepted', profileId: 'a', profileName: 'Анна' },
		2: { confidence: 0, band: 0, state: 'overridden' },
	}

	it('renders a fully confirmed list read-only with rename and reset', async () => {
		const { onReset, onReject, onMerge, onRename } = renderPanel({
			speakers: [1, 2],
			speakerNames: { 1: 'Анна', 2: 'Мария' },
			speakerNameSources: { 1: 'auto', 2: 'user' },
			memory: memory(confirmedMemory),
			canReset: true,
		})

		expect(screen.getByText(m.speakerListConfirmed())).toBeTruthy()
		expect(screen.queryByRole('button', { name: m.speakerReject() })).toBeNull()
		expect(screen.queryByRole('button', { name: m.speakerMergeInto({ name: 'Анна' }) })).toBeNull()
		expect(screen.queryByText(m.speakerPickProfile())).toBeNull()
		expect(onReject).not.toHaveBeenCalled()
		expect(onMerge).not.toHaveBeenCalled()
		// Remembering a voice is a profile action, not a pending one: it stays available.
		expect(screen.getByRole('button', { name: m.speakerRememberAdd() })).toBeTruthy()

		// The name stays editable while the list is confirmed.
		const input = screen.getAllByLabelText(m.renameSpeaker())[0]
		await userEvent.clear(input)
		await userEvent.type(input, 'Анна Петрова')
		await userEvent.click(screen.getAllByRole('button', { name: m.renameSpeaker() })[0])
		expect(onRename).toHaveBeenCalledWith(1, 'Анна Петрова')

		await userEvent.click(screen.getByRole('button', { name: m.speakerResetList() }))
		expect(onReset).toHaveBeenCalled()
	})

	it('states that the determination cannot re-run without stored embeddings', () => {
		renderPanel({
			speakers: [1, 2],
			speakerNames: { 1: 'Анна', 2: 'Мария' },
			speakerNameSources: { 1: 'auto', 2: 'user' },
			memory: memory(confirmedMemory),
			canReset: false,
		})
		expect(screen.getByText(m.speakerResetUnavailable())).toBeTruthy()
		expect(screen.queryByRole('button', { name: m.speakerResetList() })).toBeNull()
		// The stored names stay.
		expect(screen.getByText('Анна')).toBeTruthy()
		expect(screen.getByText('Мария')).toBeTruthy()
	})

	it('keeps every row’s actions while the list is not fully confirmed', () => {
		renderPanel({
			speakers: [1, 2],
			speakerNames: { 1: 'Анна' },
			memory: memory({
				1: { confidence: 92, band: 75, state: 'accepted', profileId: 'a', profileName: 'Анна' },
				2: { confidence: 60, band: 50, state: 'confirm', profileId: 'b', profileName: 'Boris' },
			}),
		})

		expect(screen.queryByText(m.speakerListConfirmed())).toBeNull()
		expect(screen.queryByRole('button', { name: m.speakerResetList() })).toBeNull()
		expect(screen.getByRole('button', { name: m.speakerAccept() })).toBeTruthy()
		expect(screen.getAllByRole('button', { name: m.speakerReject() })).toHaveLength(2)
	})

	it('shows every row’s actions on a reopened unconfirmed meeting', () => {
		renderPanel({
			speakers: [1],
			speakerNames: { 1: 'Анна' },
			memory: memory({ 1: { confidence: 60, band: 50, state: 'confirm', profileId: 'a', profileName: 'Анна' } }),
			segments: [line(1, 0, 20)],
			mediaPath: '/media/meeting/audio.wav',
			hydrated: true,
		})

		expect(screen.getByRole('button', { name: m.speakerPlayExcerpt() })).toBeTruthy()
		expect(screen.getByRole('button', { name: m.speakerAccept() })).toBeTruthy()
		expect(screen.getByRole('button', { name: m.speakerReject() })).toBeTruthy()
		expect(screen.getByRole('button', { name: m.renameSpeaker() })).toBeTruthy()
	})

	it('keeps the empty state without a confirmed note or reset action', () => {
		renderPanel({ speakers: [] })

		expect(screen.getByText(m.speakerNoSpeakers())).toBeTruthy()
		expect(screen.queryByText(m.speakerListConfirmed())).toBeNull()
		expect(screen.queryByRole('button', { name: m.speakerResetList() })).toBeNull()
	})

	it('hides the reset area while the transcript is not editable', () => {
		renderPanel({
			speakers: [1],
			speakerNames: { 1: 'Анна' },
			speakerNameSources: { 1: 'auto' },
			memory: memory({ 1: { confidence: 92, band: 75, state: 'accepted', profileId: 'a' } }),
			canReset: true,
			onReset: vi.fn(),
			editable: false,
		})

		expect(screen.queryByRole('button', { name: m.speakerResetList() })).toBeNull()
		expect(screen.queryByLabelText(m.renameSpeaker())).toBeNull()
	})
})

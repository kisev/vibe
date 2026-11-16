// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { m } from '~/paraglide/messages.js'
import type { SpeakerMemory } from '~/lib/speaker-memory'
import { encodeEmbedding, type SpeakerProfile } from '~/lib/speaker-profiles'
import { SpeakersPanel } from './speakers-panel'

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

function renderPanel(props: Partial<React.ComponentProps<typeof SpeakersPanel>> = {}) {
	const handlers = {
		onAccept: vi.fn(),
		onReject: vi.fn(),
		onRename: vi.fn(),
		onChooseProfile: vi.fn(),
		onRemember: vi.fn(() => true),
		onMerge: vi.fn(),
	}
	const view = render(
		<SpeakersPanel
			open
			onOpenChange={() => {}}
			speakers={[1]}
			profiles={profiles}
			editable
			{...handlers}
			{...props}
		/>,
	)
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
	function fakeAudioFactory() {
		const created: { src: string; play: ReturnType<typeof vi.fn>; pause: ReturnType<typeof vi.fn> }[] = []
		const createAudio = (src: string) => {
			const audio = {
				src,
				paused: false,
				onended: null as (() => void) | null,
				play: vi.fn(async () => {}),
				pause: vi.fn(() => {}),
			}
			created.push(audio as unknown as (typeof created)[number])
			return audio as unknown as HTMLAudioElement
		}
		return { created, createAudio }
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

	it('disables play when the speaker has no usable excerpt', () => {
		renderPanel({ memory: memory({ 1: { confidence: 0, band: 0, state: 'undetermined' } }) })
		const button = screen.getByRole('button', { name: m.speakerExcerptUnavailable() })
		expect((button as HTMLButtonElement).disabled).toBe(true)
	})
})

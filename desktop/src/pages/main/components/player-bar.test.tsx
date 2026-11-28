// @vitest-environment jsdom

import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { m } from '~/paraglide/messages.js'
import { TooltipProvider } from '~/components/ui/tooltip'
import { PLAYBACK_RELEASE_EVENT } from '~/lib/transcripts-store'
import type { Job } from '../hooks/use-transcribe-queue'
import PlayerBar, { PLAYER_SEEK_EVENT } from './player-bar'

const audioInstances: FakeAudio[] = []

class FakeAudio {
	src: string
	currentTime = 0
	duration = Number.NaN
	paused = true
	playbackRate = 1
	// False until the rate hook arms the element: distinguishes an element the hook has
	// configured from one nobody re-armed after a playback release.
	preservesPitch = false
	preload = ''

	constructor(src: string) {
		this.src = src
		audioInstances.push(this)
	}

	addEventListener() {}
	removeEventListener() {}
	removeAttribute(name: string) {
		if (name === 'src') this.src = ''
	}
	load() {}
	pause() {
		this.paused = true
	}
	play() {
		this.paused = false
		return Promise.resolve()
	}
}

vi.mock('@tauri-apps/api/core', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@tauri-apps/api/core')>()
	return {
		...actual,
		convertFileSrc: (path: string) => `asset://${path}`,
		invoke: vi.fn(async () => undefined),
	}
})
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn(async () => null) }))
vi.mock('@tauri-apps/plugin-fs', () => ({ copyFile: vi.fn(async () => undefined) }))

beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false
	Element.prototype.releasePointerCapture ??= () => {}
	Element.prototype.setPointerCapture ??= () => {}
	Element.prototype.scrollIntoView ??= () => {}
})

beforeEach(() => {
	audioInstances.length = 0
	vi.stubGlobal('Audio', FakeAudio)
})

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
})

function job(overrides: Partial<Job> = {}): Job {
	return {
		id: 'job-1',
		name: 'Standup',
		path: '/projects/Standup/audio.wav',
		status: 'done',
		progress: 100,
		segments: [],
		tracks: [
			{ file: 'tracks/01-USB Mic.wav', name: 'USB Mic', path: '/projects/Standup/tracks/01-USB Mic.wav', role: 'microphone' },
			{ file: 'tracks/02-Line Out.wav', name: 'Line Out', path: '/projects/Standup/tracks/02-Line Out.wav', role: 'system' },
		],
		...overrides,
	}
}

function lastSource() {
	return audioInstances[audioInstances.length - 1]?.src
}

describe('the transcript player track selector', () => {
	it('plays the mix by default and switches the audio source to a recorded device track', async () => {
		const user = userEvent.setup()
		render(
			<TooltipProvider>
				<PlayerBar job={job()} />
			</TooltipProvider>,
		)

		// The mix is what transcription used, and it is the default playback source.
		expect(lastSource()).toBe('asset:///projects/Standup/audio.wav')
		const selector = screen.getByRole('combobox', { name: m.audioTrack() })
		expect(selector.textContent).toContain(m.trackMix())

		await user.click(selector)
		// Every device track is offered with its capture side, next to the mix.
		expect(await screen.findByRole('option', { name: `${m.trackMix()}` })).toBeTruthy()
		expect(screen.getByRole('option', { name: /USB Mic/ })).toBeTruthy()
		expect(screen.getByRole('option', { name: /Line Out/ })).toBeTruthy()

		await user.click(screen.getByRole('option', { name: /USB Mic/ }))

		expect(lastSource()).toBe('asset:///projects/Standup/tracks/01-USB Mic.wav')
		// The selector names the track that is now playing, including its role.
		expect(screen.getByRole('combobox', { name: m.audioTrack() }).textContent).toContain('USB Mic')
		expect(screen.getByRole('combobox', { name: m.audioTrack() }).textContent).toContain(m.trackRoleMicrophone())

		// Switching again keeps the player on the same surface.
		await user.click(screen.getByRole('combobox', { name: m.audioTrack() }))
		await user.click(screen.getByRole('option', { name: /Line Out/ }))
		expect(lastSource()).toBe('asset:///projects/Standup/tracks/02-Line Out.wav')
	})

	it('offers no selector when the meeting has no device tracks', () => {
		render(
			<TooltipProvider>
				<PlayerBar job={job({ tracks: undefined })} />
			</TooltipProvider>,
		)
		expect(screen.queryByRole('combobox', { name: m.audioTrack() })).toBeNull()
		expect(lastSource()).toBe('asset:///projects/Standup/audio.wav')
	})
})

describe('releasing the playback holds of a deleted meeting', () => {
	const meeting = { folder: '/projects/Standup', id: 'meeting-1', name: 'Standup' }

	it('stops and releases the audio element, not just pauses it', async () => {
		const user = userEvent.setup()
		render(
			<TooltipProvider>
				<PlayerBar job={job({ meeting })} />
			</TooltipProvider>,
		)
		const audio = audioInstances[0]!
		await user.click(screen.getByRole('button', { name: m.play() }))
		expect(audio.paused).toBe(false)

		act(() => {
			window.dispatchEvent(new CustomEvent(PLAYBACK_RELEASE_EVENT, { detail: { folder: meeting.folder } }))
		})

		// The source is let go of, so the file handle behind it closes before the removal runs.
		expect(audio.paused).toBe(true)
		expect(audio.src).toBe('')
		expect(screen.getByRole('button', { name: m.play() })).toBeTruthy()
	})

	it('re-arms the player from the same source on the next play after a failed removal', async () => {
		const user = userEvent.setup()
		render(
			<TooltipProvider>
				<PlayerBar job={job({ meeting })} />
			</TooltipProvider>,
		)
		const original = audioInstances[0]!
		expect(original.preservesPitch).toBe(true)
		await user.click(screen.getByRole('button', { name: m.play() }))
		act(() => {
			window.dispatchEvent(new CustomEvent(PLAYBACK_RELEASE_EVENT, { detail: { folder: meeting.folder } }))
		})
		expect(original.src).toBe('')

		// The release never re-attaches — the meeting's deletion must not find the app holding
		// its own file. The element comes back lazily, from the row's unchanged source, and the
		// rate hook re-applies its settings to the fresh element (the epoch in its audioKey).
		const created = audioInstances.length
		await user.click(screen.getByRole('button', { name: m.play() }))
		expect(audioInstances.length).toBe(created + 1)
		const reArmed = audioInstances[created]!
		expect(reArmed).not.toBe(original)
		expect(reArmed.src).toBe('asset:///projects/Standup/audio.wav')
		expect(reArmed.paused).toBe(false)
		expect(reArmed.preservesPitch).toBe(true)
	})

	it('re-arms on a transcript timestamp seek after a failed removal', async () => {
		render(
			<TooltipProvider>
				<PlayerBar job={job({ meeting })} />
			</TooltipProvider>,
		)
		act(() => {
			window.dispatchEvent(new CustomEvent(PLAYBACK_RELEASE_EVENT, { detail: { folder: meeting.folder } }))
		})

		// A timestamp click while the meeting stayed open brings the element back and seeks it,
		// instead of silently no-oping until the user happens to hit play.
		const created = audioInstances.length
		act(() => {
			window.dispatchEvent(new CustomEvent(PLAYER_SEEK_EVENT, { detail: { seconds: 12 } }))
		})
		expect(audioInstances.length).toBe(created + 1)
		const reArmed = audioInstances[created]!
		expect(reArmed.src).toBe('asset:///projects/Standup/audio.wav')
		expect(reArmed.currentTime).toBe(12)
		expect(reArmed.preservesPitch).toBe(true)
	})

	it('keeps playing when another meeting is deleted', async () => {
		const user = userEvent.setup()
		render(
			<TooltipProvider>
				<PlayerBar job={job({ meeting })} />
			</TooltipProvider>,
		)
		await user.click(screen.getByRole('button', { name: m.play() }))
		const audio = audioInstances[audioInstances.length - 1]!

		act(() => {
			window.dispatchEvent(new CustomEvent(PLAYBACK_RELEASE_EVENT, { detail: { folder: '/projects/Other' } }))
		})

		expect(audio.paused).toBe(false)
	})
})

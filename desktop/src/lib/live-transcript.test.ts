import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
	dropOverlap,
	EMPTY_LIVE_TRANSCRIPT_STATE,
	LiveTranscript,
	looksLikeQuestion,
	type LiveWindowResponse,
} from './live-transcript'

function response(utterances: LiveWindowResponse['utterances'], patch: Partial<LiveWindowResponse> = {}): LiveWindowResponse {
	return { recordingMs: 20_000, utterances, heard: utterances.length > 0, busy: false, ...patch }
}

function segment(source: 'microphone' | 'system', start: number, stop: number, text: string) {
	return { source, start, stop, text }
}

function session(request: (input: { windowSeconds: number; language: string }) => Promise<LiveWindowResponse>, initialDelayMs = 100_000) {
	const states: string[] = []
	const transcript = new LiveTranscript({
		request,
		cadenceMs: 5_000,
		initialDelayMs,
		windowSeconds: 20,
		now: () => Date.now(),
		onChange: (state) => states.push(state.status),
	})
	return { transcript, states }
}

beforeEach(() => {
	vi.useFakeTimers()
	vi.setSystemTime(new Date('2026-01-01T10:00:00Z'))
})

afterEach(() => {
	vi.useRealTimers()
})

describe('overlap matching', () => {
	it('drops the longest suffix a new window repeats', () => {
		expect(dropOverlap('hello world how are you', 'how are you doing today')).toBe('doing today')
		expect(dropOverlap('the release is friday', 'the release is friday')).toBe('')
		expect(dropOverlap('the release is friday', 'and the migration is thursday')).toBe('and the migration is thursday')
	})

	it('ignores punctuation and case at the boundary', () => {
		expect(dropOverlap('ship on Friday.', 'friday, after the review')).toBe('after the review')
	})

	it('does not swallow a new sentence on one shared word', () => {
		expect(dropOverlap('and then we agreed', 'and the cap is fine')).toBe('and the cap is fine')
	})
})

describe('the committed transcript', () => {
	it('commits in order and drops the boundary overlap between windows', async () => {
		const answers = [
			response([segment('microphone', 0, 4, 'hello world how are you')]),
			response([segment('microphone', 2, 6, 'how are you doing today')]),
		]
		const { transcript } = session(async () => answers.shift() ?? response([]))
		transcript.begin()

		await transcript.poll()
		await transcript.poll()

		expect(transcript.current.utterances.map((utterance) => utterance.text)).toEqual(['hello world how are you', 'doing today'])
		expect(transcript.current.utterances.map((utterance) => utterance.id)).toEqual([1, 2])
		expect(transcript.current.lastCommittedAt).not.toBeNull()
		transcript.stop()
	})

	it('commits a voice heard on both tracks once', async () => {
		const answers = [
			response([
				segment('microphone', 0, 5, 'let us ship on friday'),
				segment('system', 0, 5, 'let us ship on friday'),
				segment('system', 5, 9, 'and the migration is thursday'),
			]),
		]
		const { transcript } = session(async () => answers.shift() ?? response([]))
		transcript.begin()

		await transcript.poll()

		expect(transcript.current.utterances.map((utterance) => utterance.text)).toEqual([
			'let us ship on friday',
			'and the migration is thursday',
		])
		expect(transcript.current.utterances.map((utterance) => utterance.source)).toEqual(['microphone', 'system'])
		transcript.stop()
	})

	it('skips a window whose whole segment was already committed', async () => {
		const answers = [
			response([segment('microphone', 0, 5, 'the same sentence')]),
			response([segment('microphone', 0, 5, 'the same sentence')]),
		]
		const { transcript } = session(async () => answers.shift() ?? response([]))
		transcript.begin()
		await transcript.poll()
		await transcript.poll()
		expect(transcript.current.utterances).toHaveLength(1)
		transcript.stop()
	})

	it('marks a question addressed to the person', async () => {
		const { transcript } = session(async () => response([segment('microphone', 0, 3, 'Could you send the deck?')]))
		transcript.begin()
		await transcript.poll()
		expect(transcript.current.utterances[0]).toMatchObject({ question: true })
		transcript.stop()
	})

	it('ignores a busy reply', async () => {
		const { transcript } = session(async () => response([segment('microphone', 0, 3, 'hello there')], { busy: true }))
		transcript.begin()
		await transcript.poll()
		expect(transcript.current.utterances).toHaveLength(0)
		transcript.stop()
	})
})

describe('one request in flight', () => {
	it('does not start a second poll while the first is pending', async () => {
		const pending: Array<(value: LiveWindowResponse) => void> = []
		const request = vi.fn(() => new Promise<LiveWindowResponse>((resolve) => pending.push(resolve)))
		const { transcript } = session(request)
		transcript.begin()

		const first = transcript.poll()
		await transcript.poll()
		expect(request).toHaveBeenCalledTimes(1)
		expect(transcript.current.status).toBe('transcribing')

		pending[0](response([segment('microphone', 0, 3, 'one two three')]))
		await first
		expect(transcript.current.status).toBe('listening')
		transcript.stop()
	})

	it('shows the last committed time while a slow request is pending', async () => {
		const pending: Array<(value: LiveWindowResponse) => void> = []
		let call = 0
		const request = vi.fn(() => {
			call += 1
			if (call === 1) return Promise.resolve(response([segment('microphone', 0, 3, 'one two three')]))
			return new Promise<LiveWindowResponse>((resolve) => pending.push(resolve))
		})
		const { transcript } = session(request)
		transcript.begin()
		await transcript.poll()
		const committedAt = transcript.current.lastCommittedAt
		expect(committedAt).not.toBeNull()

		const slow = transcript.poll()
		expect(transcript.current.status).toBe('transcribing')
		expect(transcript.current.lastCommittedAt).toBe(committedAt)
		expect(request).toHaveBeenCalledTimes(2)

		pending[0](response([segment('microphone', 3, 6, 'four five six')]))
		await slow
		expect(transcript.current.status).toBe('listening')
		expect(transcript.current.utterances).toHaveLength(2)
		transcript.stop()
	})

	it('ignores a reply that lands after the session stopped', async () => {
		const pending: Array<(value: LiveWindowResponse) => void> = []
		const { transcript } = session(() => new Promise<LiveWindowResponse>((resolve) => pending.push(resolve)))
		transcript.begin()
		const slow = transcript.poll()
		transcript.stop()
		pending[0](response([segment('microphone', 0, 3, 'late words')]))
		await slow
		expect(transcript.current).toEqual(EMPTY_LIVE_TRANSCRIPT_STATE)
	})
})

describe('the question heuristic', () => {
	it('recognizes interrogatives addressed to the person', () => {
		expect(looksLikeQuestion('Can you send the deck?')).toBe(true)
		expect(looksLikeQuestion('What do you think about Friday?')).toBe(true)
		expect(looksLikeQuestion('Можешь отправить отчёт?')).toBe(true)
		expect(looksLikeQuestion('Could you share your screen')).toBe(true)
	})

	it('leaves statements alone', () => {
		expect(looksLikeQuestion('I can send the deck.')).toBe(false)
		expect(looksLikeQuestion('The migration lands Thursday.')).toBe(false)
		expect(looksLikeQuestion('')).toBe(false)
	})
})

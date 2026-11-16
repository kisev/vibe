import { describe, expect, it } from 'vitest'
import { mergeSpeakerVoice, type SpeakerVoiceState } from './speaker-merge'

function state(): SpeakerVoiceState {
	return {
		segments: [
			{ start: 0, stop: 100, text: 'one', speaker: 1 },
			{ start: 100, stop: 200, text: 'two', speaker: 2, speakers: [1, 2] },
			{ start: 200, stop: 300, text: 'three', speaker: 2 },
		],
		speakerNames: { 1: 'Анна', 2: 'Анна' },
		speakerNameSources: { 1: 'user', 2: 'auto' },
		speakerMemory: {
			1: { confidence: 80, band: 75, state: 'overridden', remembered: true },
			2: { confidence: 95, band: 75, state: 'auto', profileId: 'a', profileName: 'Анна' },
		},
		speakerEmbeddings: { 1: { embedding: 'AA==', dims: 1 }, 2: { embedding: 'AQ==', dims: 1 } },
		speakerExcerpts: { 1: '/tmp/1.wav', 2: '/tmp/2.wav' },
	}
}

describe('mergeSpeakerVoice', () => {
	it('relabels every segment and dedupes the speaker sets', () => {
		const merged = mergeSpeakerVoice(state(), 2, 1)
		expect(merged.segments.map((segment) => segment.speaker)).toEqual([1, 1, 1])
		expect(merged.segments[1].speakers).toEqual([1])
	})

	it('keeps a user-typed name over a matched one', () => {
		const merged = mergeSpeakerVoice(state(), 1, 2)
		expect(merged.speakerNames?.[2]).toBe('Анна')
		expect(merged.speakerNameSources?.[2]).toBe('user')
		expect(merged.speakerNames?.[1]).toBeUndefined()
	})

	it('keeps the stronger memory entry and any remembered flag', () => {
		const merged = mergeSpeakerVoice(state(), 1, 2)
		expect(merged.speakerMemory?.[2]?.confidence).toBe(95)
		expect(merged.speakerMemory?.[2]?.remembered).toBe(true)
		expect(merged.speakerMemory?.[1]).toBeUndefined()
	})

	it('drops the folded voice embedding and excerpt', () => {
		const merged = mergeSpeakerVoice(state(), 2, 1)
		expect(merged.speakerEmbeddings?.[2]).toBeUndefined()
		expect(merged.speakerExcerpts?.[2]).toBeUndefined()
		expect(merged.speakerEmbeddings?.[1]).toBeTruthy()
		expect(merged.speakerExcerpts?.[1]).toBe('/tmp/1.wav')
	})

	it('leaves the state untouched for the same speaker', () => {
		const before = state()
		expect(mergeSpeakerVoice(before, 1, 1)).toBe(before)
	})
})

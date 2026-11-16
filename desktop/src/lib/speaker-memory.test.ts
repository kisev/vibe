import { describe, expect, it } from 'vitest'

import {
	acceptSpeaker,
	applyNamingPolicy,
	chooseSpeakerProfile,
	decodeEmbeddings,
	encodeEmbeddings,
	overrideSpeakerName,
	rejectSpeaker,
	rememberSpeaker,
} from './speaker-memory'
import { emptyProfiles, encodeEmbedding, type SpeakerProfile } from './speaker-profiles'

function profile(id: string, vector: number[], name = id): SpeakerProfile {
	return {
		id,
		name,
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		samples: [{ ...encodeEmbedding(vector), recordedAt: '2026-01-01T00:00:00.000Z' }],
	}
}

function withSimilarity(similarity: number): number[] {
	return [similarity, Math.sqrt(1 - similarity * similarity)]
}

describe('naming policy', () => {
	it('fills a clear match automatically', () => {
		const result = applyNamingPolicy({ embeddings: { 1: [1, 0] }, profiles: [profile('a', [1, 0], 'Анна')] })
		expect(result.names[1]).toBe('Анна')
		expect(result.nameSources[1]).toBe('auto')
		expect(result.memory[1]).toMatchObject({ state: 'auto', band: 100, profileId: 'a' })
	})

	it('fills an uncertain match but marks it unconfirmed', () => {
		const result = applyNamingPolicy({ embeddings: { 1: [1, 0] }, profiles: [profile('a', withSimilarity(0.5), 'Анна')] })
		expect(result.names[1]).toBe('Анна')
		expect(result.nameSources[1]).toBe('confirm')
		expect(result.memory[1].state).toBe('confirm')
	})

	it('leaves an unknown voice undetermined without a name', () => {
		const result = applyNamingPolicy({ embeddings: { 1: [1, 0] }, profiles: [profile('a', withSimilarity(0.2), 'Анна')] })
		expect(result.names[1]).toBeUndefined()
		expect(result.memory[1].state).toBe('undetermined')
		expect(result.memory[1].profileName).toBeUndefined()
	})

	it('never replaces a name the user typed', () => {
		const result = applyNamingPolicy({
			embeddings: { 1: [1, 0] },
			profiles: [profile('a', [1, 0], 'Анна')],
			names: { 1: 'Мария' },
			nameSources: { 1: 'user' },
		})
		expect(result.names[1]).toBe('Мария')
		expect(result.memory[1].state).toBe('overridden')
	})

	it('re-evaluates an automatic name when the threshold moves', () => {
		const first = applyNamingPolicy({ embeddings: { 1: withSimilarity(0.8) }, profiles: [profile('a', [1, 0], 'Анна')] })
		expect(first.nameSources[1]).toBe('auto')
		const second = applyNamingPolicy({
			embeddings: { 1: withSimilarity(0.8) },
			profiles: [profile('a', [1, 0], 'Анна')],
			names: first.names,
			nameSources: first.nameSources,
			memory: first.memory,
			thresholds: { autoNameAt: 99 },
		})
		expect(second.names[1]).toBe('Анна')
		expect(second.memory[1].state).toBe('confirm')
	})

	it('keeps a rejected proposal rejected on reopen', () => {
		const rejected = rejectSpeaker(
			applyNamingPolicy({ embeddings: { 1: [1, 0] }, profiles: [profile('a', [1, 0], 'Анна')] }),
			1,
		)
		expect(rejected.names[1]).toBeUndefined()
		const reopened = applyNamingPolicy({
			embeddings: { 1: [1, 0] },
			profiles: [profile('a', [1, 0], 'Анна')],
			names: rejected.names,
			nameSources: rejected.nameSources,
			memory: rejected.memory,
		})
		expect(reopened.names[1]).toBeUndefined()
		expect(reopened.memory[1].state).toBe('rejected')
	})

	it('keeps an accepted match accepted', () => {
		const accepted = acceptSpeaker(applyNamingPolicy({ embeddings: { 1: [1, 0] }, profiles: [profile('a', [1, 0], 'Анна')] }), 1)
		const reopened = applyNamingPolicy({
			embeddings: { 1: [1, 0] },
			profiles: [],
			names: accepted.names,
			nameSources: accepted.nameSources,
			memory: accepted.memory,
		})
		expect(reopened.names[1]).toBe('Анна')
		expect(reopened.memory[1].state).toBe('accepted')
	})

	it('keeps a remembered voice marked through a reopen', () => {
		const first = applyNamingPolicy({ embeddings: { 1: [1, 0] }, profiles: [profile('a', [1, 0], 'Анна')] })
		first.memory[1].remembered = true
		const reopened = applyNamingPolicy({
			embeddings: { 1: [1, 0] },
			profiles: [profile('a', [1, 0], 'Анна')],
			names: first.names,
			nameSources: first.nameSources,
			memory: first.memory,
		})
		expect(reopened.memory[1].remembered).toBe(true)
	})

	it('treats a deleted profile as an undetermined speaker', () => {
		const before = applyNamingPolicy({ embeddings: { 1: [1, 0] }, profiles: [profile('a', [1, 0], 'Анна')] })
		const reopened = applyNamingPolicy({
			embeddings: { 1: [1, 0] },
			profiles: [],
			names: before.names,
			nameSources: before.nameSources,
			memory: before.memory,
		})
		expect(reopened.names[1]).toBeUndefined()
		expect(reopened.memory[1].state).toBe('undetermined')
	})
})

describe('overrides', () => {
	it('drops the profile link when the user types another name', () => {
		const matched = applyNamingPolicy({ embeddings: { 1: [1, 0] }, profiles: [profile('a', [1, 0], 'Анна')] })
		const overridden = overrideSpeakerName(matched, 1, 'Мария')
		expect(overridden.names[1]).toBe('Мария')
		expect(overridden.nameSources[1]).toBe('user')
		expect(overridden.memory[1]).toMatchObject({ state: 'overridden' })
		expect(overridden.memory[1].profileId).toBeUndefined()
	})

	it('points a speaker at another profile', () => {
		const chosen = chooseSpeakerProfile(
			{ names: {}, nameSources: {}, memory: {} },
			1,
			profile('b', [1, 0], 'Boris'),
		)
		expect(chosen.names[1]).toBe('Boris')
		expect(chosen.memory[1]).toMatchObject({ state: 'accepted', profileId: 'b' })
	})
})

describe('remembering a voice', () => {
	it('creates exactly one profile for a new name', () => {
		const result = rememberSpeaker(emptyProfiles(), { name: 'Анна', embedding: [1, 2, 3], id: 'a' })
		expect(result.created).toBe(true)
		expect(result.file.profiles).toHaveLength(1)
		expect(result.file.profiles[0].name).toBe('Анна')
	})

	it('adds a sample to a confirmed profile instead of duplicating it', () => {
		const file = rememberSpeaker(emptyProfiles(), { name: 'Анна', embedding: [1, 2, 3], id: 'a' }).file
		const result = rememberSpeaker(file, { name: 'Анна', embedding: [4, 5, 6], profileId: 'a' })
		expect(result.created).toBe(false)
		expect(result.file.profiles).toHaveLength(1)
		expect(result.file.profiles[0].samples).toHaveLength(2)
	})

	it('extends a profile with the same name', () => {
		const file = rememberSpeaker(emptyProfiles(), { name: 'Анна', embedding: [1, 2, 3], id: 'a' }).file
		const result = rememberSpeaker(file, { name: ' анна ', embedding: [4, 5, 6] })
		expect(result.created).toBe(false)
		expect(result.file.profiles).toHaveLength(1)
	})
})

describe('record encoding', () => {
	it('round-trips embeddings through the compact form', () => {
		const stored = encodeEmbeddings({ 1: [0.5, -0.25, 1], 2: [1, 0] })
		const decoded = decodeEmbeddings(stored)
		expect(decoded[1]).toHaveLength(3)
		expect(decoded[1][0]).toBeCloseTo(0.5, 6)
		expect(decoded[2]).toEqual([1, 0])
	})
})

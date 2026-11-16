import { describe, expect, it } from 'vitest'

import {
	band,
	calibrationFor,
	confidenceFromSimilarity,
	DEFAULT_CALIBRATION,
	DEFAULT_THRESHOLDS,
	matchSpeaker,
	normalizeThresholds,
	profileScore,
	RUNNER_UP_MARGIN,
} from './speaker-matching'
import { encodeEmbedding, type SpeakerProfile, type SpeakerSample } from './speaker-profiles'

function sample(vector: number[]): SpeakerSample {
	return { ...encodeEmbedding(vector), recordedAt: '2026-01-01T00:00:00.000Z' }
}

function profile(id: string, vector: number[], name = id): SpeakerProfile {
	return { id, name, createdAt: '', updatedAt: '', samples: [sample(vector)] }
}

/** A unit vector whose cosine to `[1, 0]` is exactly `similarity`. */
function withSimilarity(similarity: number): number[] {
	return [similarity, Math.sqrt(1 - similarity * similarity)]
}

describe('calibration', () => {
	it('is monotonic over the whole range', () => {
		let previous = -1
		for (let similarity = 0; similarity <= 1.0001; similarity += 0.01) {
			const confidence = confidenceFromSimilarity(similarity)
			expect(confidence).toBeGreaterThanOrEqual(previous)
			previous = confidence
		}
	})

	it('hits the knots and clamps outside them', () => {
		for (const knot of DEFAULT_CALIBRATION) {
			expect(confidenceFromSimilarity(knot.similarity)).toBeCloseTo(knot.confidence, 6)
		}
		expect(confidenceFromSimilarity(0)).toBe(0)
		expect(confidenceFromSimilarity(1)).toBe(100)
	})

	it('uses the knots stored for the active model', () => {
		expect(calibrationFor('nvidia-titanet-large')).toBe(DEFAULT_CALIBRATION)
		// An uncalibrated model falls back to the same shape rather than raw cosine.
		expect(calibrationFor('someone-elses-model')).toBe(DEFAULT_CALIBRATION)
		expect(matchSpeaker([1, 0], [profile('a', [1, 0])], { modelId: 'nvidia-titanet-large' }).state).toBe('auto')
	})
})

describe('thresholds', () => {
	it('keeps the asking threshold at or below the automatic one', () => {
		expect(normalizeThresholds({ autoNameAt: 80, askAt: 90 })).toEqual({ autoNameAt: 80, askAt: 80 })
		expect(normalizeThresholds({ autoNameAt: -10, askAt: 300 })).toEqual({ autoNameAt: 0, askAt: 0 })
		expect(normalizeThresholds({})).toEqual(DEFAULT_THRESHOLDS)
	})
})

describe('bands', () => {
	it('floors the percentage into the 25-point bands', () => {
		expect(band(0)).toBe(0)
		expect(band(24.9)).toBe(0)
		expect(band(25)).toBe(25)
		expect(band(74)).toBe(50)
		expect(band(75)).toBe(75)
		expect(band(92)).toBe(75)
		expect(band(100)).toBe(100)
	})
})

describe('matching', () => {
	it('auto-names a clear single match', () => {
		const match = matchSpeaker([1, 0], [profile('a', [1, 0])])
		expect(match.state).toBe('auto')
		expect(match.profile?.id).toBe('a')
		expect(match.confidence).toBe(100)
	})

	it('asks for confirmation in the middle band', () => {
		const match = matchSpeaker([1, 0], [profile('a', withSimilarity(0.5))])
		expect(match.state).toBe('confirm')
		expect(match.confidence).toBeGreaterThanOrEqual(DEFAULT_THRESHOLDS.askAt)
		expect(match.confidence).toBeLessThan(DEFAULT_THRESHOLDS.autoNameAt)
	})

	it('leaves an unknown voice undetermined without a profile name', () => {
		const match = matchSpeaker([1, 0], [profile('a', withSimilarity(0.2))])
		expect(match.state).toBe('undetermined')
		expect(match.profile).toBeNull()
		expect(match.confidence).toBeLessThan(DEFAULT_THRESHOLDS.askAt)
	})

	it('does not auto-name when the runner-up is within the margin', () => {
		const match = matchSpeaker([1, 0], [profile('a', [1, 0]), profile('b', [1, 0])])
		expect(match.state).toBe('confirm')
		expect(match.runnerUp?.profileId).toBe('b')
		expect(match.confidence - (match.runnerUp?.confidence ?? 0)).toBeLessThan(RUNNER_UP_MARGIN)
	})

	it('auto-names when the runner-up falls outside the margin', () => {
		const match = matchSpeaker([1, 0], [profile('a', withSimilarity(0.95)), profile('b', withSimilarity(0.4))])
		expect(match.state).toBe('auto')
	})

	it('treats a deleted profile as no match', () => {
		const before = [profile('a', [1, 0])]
		expect(matchSpeaker([1, 0], before).state).toBe('auto')
		// The store now longer lists it: nothing proposes the old id.
		const after = before.filter((candidate) => candidate.id !== 'a')
		expect(matchSpeaker([1, 0], after)).toEqual({
			state: 'undetermined',
			profile: null,
			confidence: 0,
			band: 0,
			runnerUp: null,
		})
	})

	it('changes behavior when the thresholds move', () => {
		const embedding = withSimilarity(0.8)
		const profiles = [profile('a', [1, 0])]
		expect(matchSpeaker(embedding, profiles).state).toBe('auto')
		expect(matchSpeaker(embedding, profiles, { thresholds: { autoNameAt: 99 } }).state).toBe('confirm')
		expect(matchSpeaker(embedding, profiles, { thresholds: { autoNameAt: 99, askAt: 99 } }).state).toBe('undetermined')
	})

	it('scores a profile by its best sample', () => {
		const subject: SpeakerProfile = {
			id: 'a',
			name: 'a',
			createdAt: '',
			updatedAt: '',
			samples: [sample(withSimilarity(0.4)), sample(withSimilarity(0.9))],
		}
		expect(profileScore(subject, [1, 0])).toBeCloseTo(0.9, 5)
	})
})

describe('benchmark bands', () => {
	// Russian LibriSpeech, TitaNet-Large: same-speaker pairs clustered at
	// 0.68–0.92, different speakers at 0.0–0.45. The calibration must keep the
	// top group in the "probably/definitely" bands and the rest below "possibly".
	it('places the measured same-speaker range in the top bands', () => {
		for (const similarity of [0.68, 0.75, 0.8, 0.92]) {
			expect(band(confidenceFromSimilarity(similarity))).toBeGreaterThanOrEqual(75)
			expect(confidenceFromSimilarity(similarity)).toBeGreaterThanOrEqual(DEFAULT_THRESHOLDS.autoNameAt)
		}
	})

	it('keeps the measured different-speaker range below the asking threshold', () => {
		for (const similarity of [0.0, 0.2, 0.3, 0.4]) {
			expect(band(confidenceFromSimilarity(similarity))).toBeLessThanOrEqual(50)
			expect(confidenceFromSimilarity(similarity)).toBeLessThanOrEqual(DEFAULT_THRESHOLDS.askAt)
		}
	})
})

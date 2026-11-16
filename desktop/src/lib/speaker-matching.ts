import { decodeEmbedding, type SpeakerProfile } from './speaker-profiles'

/**
 * Voice matching: cosine similarity is mapped through a monotonic calibration
 * into a 0–100 confidence, and two user thresholds decide what to do with it.
 *
 * The default knots were fitted on the Russian LibriSpeech benchmark used to
 * select TitaNet-Large: same-speaker pairs clustered around 0.68–0.92, different
 * speakers around 0.0–0.45 (112 positive and 858 negative pairs). The final
 * thresholds are confirmed on real recordings in the calibration task; the
 * shape here is what keeps a confident match from being a lucky cosine.
 */

export interface CalibrationKnot {
	similarity: number
	confidence: number
}

export const DEFAULT_CALIBRATION: readonly CalibrationKnot[] = [
	{ similarity: 0.1, confidence: 0 },
	{ similarity: 0.3, confidence: 25 },
	{ similarity: 0.45, confidence: 50 },
	{ similarity: 0.62, confidence: 75 },
	{ similarity: 0.78, confidence: 92 },
	{ similarity: 0.9, confidence: 100 },
]

/**
 * Knots are per embedding model: a second model may put the same voice at a
 * different cosine, and its bands must mean the same thing. A model without an
 * entry uses the TitaNet knots until calibration provides its own.
 */
export const DEFAULT_CALIBRATION_BY_MODEL: Readonly<Record<string, readonly CalibrationKnot[]>> = {
	'nvidia-titanet-large': DEFAULT_CALIBRATION,
}

export function calibrationFor(modelId: string): readonly CalibrationKnot[] {
	return DEFAULT_CALIBRATION_BY_MODEL[modelId] ?? DEFAULT_CALIBRATION
}

export interface Thresholds {
	/** At or above this confidence the name is filled automatically. */
	autoNameAt: number
	/** At or above this confidence the name is offered for confirmation. */
	askAt: number
}

export const DEFAULT_THRESHOLDS: Thresholds = { autoNameAt: 75, askAt: 50 }

/** Clamp user input into the contract: both in 0–100 and asking never above automatic. */
export function normalizeThresholds(thresholds: Partial<Thresholds>): Thresholds {
	const autoNameAt = clamp(thresholds.autoNameAt ?? DEFAULT_THRESHOLDS.autoNameAt)
	const askAt = Math.min(clamp(thresholds.askAt ?? DEFAULT_THRESHOLDS.askAt), autoNameAt)
	return { autoNameAt, askAt }
}
/** The best profile must beat the runner-up by this many points to auto-name. */
export const RUNNER_UP_MARGIN = 10

export type MatchState = 'auto' | 'confirm' | 'undetermined'
export type ConfidenceBand = 0 | 25 | 50 | 75 | 100

export interface SpeakerMatch {
	state: MatchState
	/** The proposed profile; null when the speaker is undetermined. */
	profile: SpeakerProfile | null
	confidence: number
	band: ConfidenceBand
	runnerUp: { profileId: string; name: string; confidence: number } | null
}

/** Piecewise-linear, monotonic mapping; clamped to the first/last knot. */
export function confidenceFromSimilarity(
	similarity: number,
	knots: readonly CalibrationKnot[] = DEFAULT_CALIBRATION,
): number {
	if (knots.length === 0) return 0
	const sorted = [...knots].sort((a, b) => a.similarity - b.similarity)
	if (similarity <= sorted[0].similarity) return clamp(sorted[0].confidence)
	for (let index = 1; index < sorted.length; index += 1) {
		const left = sorted[index - 1]
		const right = sorted[index]
		if (similarity > right.similarity) continue
		const span = right.similarity - left.similarity
		const ratio = span === 0 ? 1 : (similarity - left.similarity) / span
		return clamp(left.confidence + ratio * (right.confidence - left.confidence))
	}
	return clamp(sorted[sorted.length - 1].confidence)
}

/** The displayed 25-point band. Floor keeps a 92 from claiming "definitely". */
export function band(confidence: number): ConfidenceBand {
	const floored = Math.floor(clamp(confidence) / 25) * 25
	return floored as ConfidenceBand
}

export function cosine(a: readonly number[], b: readonly number[]): number {
	if (a.length === 0 || a.length !== b.length) return 0
	let dot = 0
	let normA = 0
	let normB = 0
	for (let index = 0; index < a.length; index += 1) {
		dot += a[index] * b[index]
		normA += a[index] * a[index]
		normB += b[index] * b[index]
	}
	if (normA === 0 || normB === 0) return 0
	return dot / Math.sqrt(normA * normB)
}

/** A profile's score is its best sample: one recording should be enough to recognize a voice. */
export function profileScore(profile: SpeakerProfile, embedding: readonly number[]): number | null {
	let best: number | null = null
	for (const sample of profile.samples) {
		const vector = decodeEmbedding(sample)
		if (!vector || vector.length !== embedding.length) continue
		const score = cosine(embedding, vector)
		if (best === null || score > best) best = score
	}
	return best
}

export function matchSpeaker(
	embedding: readonly number[],
	profiles: readonly SpeakerProfile[],
	options: {
		thresholds?: Partial<Thresholds>
		calibration?: readonly CalibrationKnot[]
		/** The active embedding model, so its own calibration applies. */
		modelId?: string
	} = {},
): SpeakerMatch {
	const thresholds = { ...DEFAULT_THRESHOLDS, ...options.thresholds }
	const calibration = options.calibration ?? (options.modelId ? calibrationFor(options.modelId) : DEFAULT_CALIBRATION)
	const candidates = profiles
		.map((profile) => {
			const score = profileScore(profile, embedding)
			return score === null ? null : { profile, confidence: confidenceFromSimilarity(score, calibration) }
		})
		.filter((candidate): candidate is { profile: SpeakerProfile; confidence: number } => candidate !== null)
		.sort((a, b) => b.confidence - a.confidence)

	const best = candidates[0]
	if (!best) {
		return { state: 'undetermined', profile: null, confidence: 0, band: 0, runnerUp: null }
	}
	const runnerUp = candidates[1]
		? {
				profileId: candidates[1].profile.id,
				name: candidates[1].profile.name,
				confidence: candidates[1].confidence,
			}
		: null

	const clearMargin = !runnerUp || best.confidence - runnerUp.confidence >= RUNNER_UP_MARGIN
	const state: MatchState =
		best.confidence >= thresholds.autoNameAt && clearMargin
			? 'auto'
			: best.confidence >= thresholds.askAt
				? 'confirm'
				: 'undetermined'

	return {
		state,
		profile: state === 'undetermined' ? null : best.profile,
		confidence: best.confidence,
		band: band(best.confidence),
		runnerUp,
	}
}

function clamp(value: number): number {
	return Math.min(100, Math.max(0, value))
}

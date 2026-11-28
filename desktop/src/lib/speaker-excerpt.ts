import type { Segment } from './transcript'

/**
 * Excerpt spans computed from the transcript's own segments.
 *
 * The span is deterministic, needs nothing from the server, and survives
 * everything the meeting's media copy survives: the longest contiguous run
 * of one speaker's speech — adjacent segments merge across short pauses —
 * clipped to a 10–15 s window anchored at the run's start. A speaker whose
 * longest run cannot fill the window has no usable span and the row says so.
 */

/** Segment timestamps are centiseconds (see `formatTimestamp` / `asJson`). */
const CENTISECONDS_PER_SECOND = 100
/** Shortest span worth offering as an excerpt. */
export const EXCERPT_MIN_SPAN = 10 * CENTISECONDS_PER_SECOND
/** Longest span played back for one speaker. */
export const EXCERPT_MAX_SPAN = 15 * CENTISECONDS_PER_SECOND
/** Pauses longer than this break a run: the span is speech, not the silence inside it. */
const MAX_RUN_GAP = 1 * CENTISECONDS_PER_SECOND

export interface ExcerptSpan {
	/** Where playback starts, in centiseconds. */
	start: number
	/** Where playback stops, in centiseconds. */
	stop: number
}

interface Run {
	speaker: number
	start: number
	stop: number
}

const runLength = (run: { start: number; stop: number }) => run.stop - run.start

/**
 * Every diarized speaker's excerpt span, keyed by the segment's one-based
 * speaker id. Speakers whose longest run is too short for the window are
 * simply absent: the panel reads that as "no usable sample".
 */
export function speakerExcerptSpans(segments: readonly Segment[]): Record<number, ExcerptSpan> {
	// The longest run per speaker, in first-seen order for a deterministic tie.
	const best = new Map<number, Run>()
	const consider = (run: Run) => {
		const current = best.get(run.speaker)
		if (!current || runLength(current) < runLength(run)) best.set(run.speaker, run)
	}

	const ordered = [...segments].sort((a, b) => a.start - b.start)
	let index = 0
	while (index < ordered.length) {
		const first = ordered[index]
		// A segment without extent is noise, not a turn boundary; an unattributed or boundary
		// line belongs to no single speaker, so neither starts a run.
		if (first.speaker == null || first.stop <= first.start) {
			index += 1
			continue
		}
		// Adjacent segments of the same speaker fold into one run across pauses up to the gap
		// bound; another speaker, a boundary line or a longer pause ends it.
		let stop = first.stop
		index += 1
		while (index < ordered.length) {
			const segment = ordered[index]
			if (segment.stop <= segment.start) {
				index += 1
				continue
			}
			if (segment.speaker !== first.speaker || segment.start - stop > MAX_RUN_GAP) break
			stop = Math.max(stop, segment.stop)
			index += 1
		}
		consider({ speaker: first.speaker, start: first.start, stop })
	}

	const spans: Record<number, ExcerptSpan> = {}
	for (const [speaker, candidate] of best) {
		if (runLength(candidate) < EXCERPT_MIN_SPAN) continue
		spans[speaker] = { start: candidate.start, stop: Math.min(candidate.stop, candidate.start + EXCERPT_MAX_SPAN) }
	}
	return spans
}

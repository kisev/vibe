import { describe, expect, it } from 'vitest'

import { EXCERPT_MAX_SPAN, EXCERPT_MIN_SPAN, speakerExcerptSpans } from './speaker-excerpt'
import type { Segment } from './transcript'

/** Times are centiseconds; `seconds` keeps the fixtures readable. */
function line(speaker: number | undefined, start: number, stop: number): Segment {
	return { speaker, start: start * 100, stop: stop * 100, text: 'x' }
}

describe('speaker excerpt spans', () => {
	it('clips a single long run to the 10–15 s window', () => {
		const spans = speakerExcerptSpans([line(1, 0, 20)])
		expect(spans[1]).toEqual({ start: 0, stop: EXCERPT_MAX_SPAN })
	})

	it('merges adjacent segments of one speaker into one run', () => {
		const spans = speakerExcerptSpans([line(1, 0, 4), line(1, 4, 7), line(1, 7, 11)])
		expect(spans[1]).toEqual({ start: 0, stop: 1100 })
	})

	it('merges across a short pause but not across a long one', () => {
		const short = speakerExcerptSpans([line(1, 0, 6), line(1, 6.8, 14)])
		expect(short[1]).toEqual({ start: 0, stop: 1400 })

		const long = speakerExcerptSpans([line(1, 0, 6), line(1, 30, 36)])
		// Two 6 s runs: neither fills the window, so the speaker has no span.
		expect(long[1]).toBeUndefined()
	})

	it('breaks a run where another speaker takes over', () => {
		const spans = speakerExcerptSpans([line(1, 0, 4), line(2, 4, 6), line(1, 6, 16)])
		expect(spans[1]).toEqual({ start: 600, stop: 1600 })
		expect(spans[2]).toBeUndefined()
	})

	it('keeps the longest run of a speaker and prefers the earliest on a tie', () => {
		const spans = speakerExcerptSpans([line(1, 0, 12), line(2, 20, 40), line(1, 60, 72)])
		expect(spans[1]).toEqual({ start: 0, stop: 1200 })
		expect(spans[2]).toEqual({ start: 2000, stop: 3500 })

		const tie = speakerExcerptSpans([line(1, 10, 25), line(1, 60, 75)])
		expect(tie[1]).toEqual({ start: 1000, stop: 2500 })
	})

	it('anchors the clip at the run start, not at zero', () => {
		const spans = speakerExcerptSpans([line(1, 5, 40)])
		expect(spans[1]).toEqual({ start: 500, stop: 500 + EXCERPT_MAX_SPAN })
	})

	it('gives a speaker with no usable span no entry', () => {
		const spans = speakerExcerptSpans([line(1, 0, 9), line(2, 0, 3)])
		expect(spans[1]).toBeUndefined()
		expect(spans[2]).toBeUndefined()
	})

	it('ignores segments without extent and breaks the run on a boundary line', () => {
		// The empty 6–6 segment is skipped, so 0–12 stays one run; the unattributed
		// 12–13 line ends it, and the trailing 13–16 run is too short to replace it.
		const spans = speakerExcerptSpans([line(1, 0, 6), { ...line(1, 6, 6) }, line(1, 6, 12), line(undefined, 12, 13), line(1, 13, 16)])
		expect(spans[1]).toEqual({ start: 0, stop: 1200 })
	})

	it('sorts unordered segments by start before walking the runs', () => {
		const spans = speakerExcerptSpans([line(1, 8, 12), line(1, 0, 8)])
		expect(spans[1]).toEqual({ start: 0, stop: 1200 })
	})

	it('keeps the window bounds at ten and fifteen seconds', () => {
		expect(EXCERPT_MIN_SPAN).toBe(1000)
		expect(EXCERPT_MAX_SPAN).toBe(1500)
	})
})

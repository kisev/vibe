import type { Segment } from './transcript'

/**
 * Read-only comparison of two transcript variants: segments pair on overlapping time spans, and a
 * row whose text is not identical is marked. A segment with no counterpart on the other side is a
 * row of its own, so nothing from either transcript is hidden.
 */

export interface AlignedRow {
	/** Union span of the row's segments, in centiseconds. */
	start: number
	stop: number
	left?: Segment
	right?: Segment
	/** True when the two texts differ, or when one side has no segment at all. */
	differs: boolean
	/** True when only one variant has a segment for this span. */
	missing: boolean
}

function normalized(text: string) {
	return text.replace(/\s+/g, ' ').trim()
}

function byStart(a: Segment, b: Segment) {
	return a.start - b.start || a.stop - b.stop
}

export function alignVariants(left: readonly Segment[], right: readonly Segment[]): AlignedRow[] {
	const a = [...left].sort(byStart)
	const b = [...right].sort(byStart)
	const rows: AlignedRow[] = []
	let i = 0
	let j = 0

	while (i < a.length || j < b.length) {
		if (i >= a.length) {
			const segment = b[j++]!
			rows.push({ start: segment.start, stop: segment.stop, right: segment, differs: true, missing: true })
			continue
		}
		if (j >= b.length) {
			const segment = a[i++]!
			rows.push({ start: segment.start, stop: segment.stop, left: segment, differs: true, missing: true })
			continue
		}

		const leftSegment = a[i]!
		const rightSegment = b[j]!
		if (leftSegment.start < rightSegment.stop && rightSegment.start < leftSegment.stop) {
			rows.push({
				start: Math.min(leftSegment.start, rightSegment.start),
				stop: Math.max(leftSegment.stop, rightSegment.stop),
				left: leftSegment,
				right: rightSegment,
				differs: normalized(leftSegment.text) !== normalized(rightSegment.text),
				missing: false,
			})
			i += 1
			j += 1
			continue
		}

		// No overlap: whichever ends first has no counterpart for now.
		if (leftSegment.stop <= rightSegment.start) {
			rows.push({ start: leftSegment.start, stop: leftSegment.stop, left: leftSegment, differs: true, missing: true })
			i += 1
		} else {
			rows.push({ start: rightSegment.start, stop: rightSegment.stop, right: rightSegment, differs: true, missing: true })
			j += 1
		}
	}

	return rows
}

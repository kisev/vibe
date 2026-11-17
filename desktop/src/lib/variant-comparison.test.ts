import { describe, expect, it } from 'vitest'
import { alignVariants } from './variant-comparison'

const segment = (start: number, stop: number, text: string) => ({ start, stop, text })

describe('variant comparison alignment', () => {
	it('pairs overlapping spans and leaves identical text unmarked', () => {
		const rows = alignVariants([segment(0, 100, 'Hello there')], [segment(0, 110, 'Hello there')])

		expect(rows).toHaveLength(1)
		expect(rows[0]).toMatchObject({ start: 0, stop: 110, differs: false, missing: false })
		expect(rows[0]?.left?.text).toBe('Hello there')
		expect(rows[0]?.right?.text).toBe('Hello there')
	})

	it('marks a pair whose text differs, ignoring whitespace runs', () => {
		const rows = alignVariants([segment(0, 100, 'Hello  there')], [segment(0, 100, 'Hello world')])

		expect(rows).toHaveLength(1)
		expect(rows[0]?.differs).toBe(true)
	})

	it('does not mark a pair that differs only in whitespace', () => {
		expect(alignVariants([segment(0, 100, 'Hello   there')], [segment(0, 100, 'Hello there')])[0]?.differs).toBe(false)
	})

	it('keeps a segment with no counterpart as a marked one-sided row', () => {
		const rows = alignVariants([segment(0, 100, 'One')], [segment(0, 100, 'One'), segment(200, 300, 'Two')])

		expect(rows).toHaveLength(2)
		expect(rows[1]).toMatchObject({ start: 200, stop: 300, differs: true, missing: true })
		expect(rows[1]?.left).toBeUndefined()
		expect(rows[1]?.right?.text).toBe('Two')
	})

	it('aligns out-of-order segments linearly by time', () => {
		const rows = alignVariants(
			[segment(200, 300, 'Second'), segment(0, 100, 'First')],
			[segment(0, 100, 'First'), segment(200, 300, 'Second')],
		)

		expect(rows.map((row) => [row.start, row.differs])).toEqual([
			[0, false],
			[200, false],
		])
	})

	it('never mutates either input', () => {
		const left = [segment(20, 40, 'b'), segment(0, 10, 'a')]
		const right = [segment(0, 10, 'a')]
		const snapshot = JSON.stringify({ left, right })

		alignVariants(left, right)

		expect(JSON.stringify({ left, right })).toBe(snapshot)
	})
})

import { describe, expect, it } from 'vitest'
import { captureDateOf, groupMeetingsByDay, meetingDayKey, type MeetingEntry } from './meeting-model'

function entry(name: string, captured: Date, created: Date): MeetingEntry {
	return {
		id: `meeting-${name}`,
		name,
		folder: `/projects/${name}`,
		sourcePath: `/audio/${name}.mp3`,
		captureDate: captured,
		createdAt: created,
		activeVariantId: 'variant-1',
		variants: [],
	}
}

describe('recents day groups', () => {
	it('dates a record by its local calendar day, not by the UTC slice', () => {
		// A meeting at 00:30 local time is in UTC still the previous day in every zone ahead of
		// UTC; slicing the ISO string would file it under yesterday.
		const justAfterMidnight = new Date(2026, 10, 19, 0, 30, 0)
		expect(captureDateOf({ createdAt: justAfterMidnight.toISOString() })).toBe('2026-11-19')
	})

	it('formats the day from local calendar parts, not the UTC instant', () => {
		// Local midnight in a zone behind UTC would move to the previous day through toISOString.
		expect(meetingDayKey(new Date(2026, 10, 18, 0, 0, 0))).toBe('2026-11-18')
		expect(meetingDayKey(new Date(2026, 10, 18, 23, 59, 0))).toBe('2026-11-18')
		expect(meetingDayKey(new Date(2026, 0, 2, 12, 0, 0))).toBe('2026-01-02')
	})

	it('groups consecutive meetings of one day and keeps the incoming order', () => {
		const groups = groupMeetingsByDay([
			entry('evening', new Date(2026, 10, 18), new Date(2026, 10, 18, 18, 0)),
			entry('morning', new Date(2026, 10, 18), new Date(2026, 10, 18, 9, 0)),
			entry('yesterday', new Date(2026, 10, 17), new Date(2026, 10, 17, 12, 0)),
		])

		expect(groups.map((group) => group.day)).toEqual(['2026-11-18', '2026-11-17'])
		expect(groups[0]?.entries.map((item) => item.name)).toEqual(['evening', 'morning'])
		expect(groups[1]?.entries.map((item) => item.name)).toEqual(['yesterday'])
	})

	it('never merges a day that reappears after another one', () => {
		// The store sorts, so this is a guard against a future caller passing an unsorted list:
		// grouping must not silently reorder or drop the repeated day.
		const groups = groupMeetingsByDay([
			entry('a', new Date(2026, 10, 18), new Date(2026, 10, 18, 18, 0)),
			entry('b', new Date(2026, 10, 17), new Date(2026, 10, 17, 12, 0)),
			entry('c', new Date(2026, 10, 18), new Date(2026, 10, 18, 8, 0)),
		])

		expect(groups.map((group) => group.day)).toEqual(['2026-11-18', '2026-11-17', '2026-11-18'])
		expect(groups.flatMap((group) => group.entries.map((item) => item.name))).toEqual(['a', 'b', 'c'])
	})

	it('returns nothing for an empty list', () => {
		expect(groupMeetingsByDay([])).toEqual([])
	})
})

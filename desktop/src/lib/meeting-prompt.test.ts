import { describe, expect, it } from 'vitest'
import {
	clampMeetingPromptDelay,
	DEFAULT_MEETING_PROMPT_DELAY_SECONDS,
	MAX_MEETING_PROMPT_DELAY_SECONDS,
	MIN_MEETING_PROMPT_DELAY_SECONDS,
} from './meeting-prompt'

describe('meeting prompt delay', () => {
	it('keeps a value inside the range the backend accepts', () => {
		expect(clampMeetingPromptDelay(0)).toBe(MIN_MEETING_PROMPT_DELAY_SECONDS)
		expect(clampMeetingPromptDelay(10)).toBe(10)
		expect(clampMeetingPromptDelay(119.6)).toBe(120)
		expect(clampMeetingPromptDelay(500)).toBe(MAX_MEETING_PROMPT_DELAY_SECONDS)
		expect(clampMeetingPromptDelay(-4)).toBe(MIN_MEETING_PROMPT_DELAY_SECONDS)
	})

	it('falls back to the default instead of persisting NaN', () => {
		expect(clampMeetingPromptDelay(Number.NaN)).toBe(DEFAULT_MEETING_PROMPT_DELAY_SECONDS)
		expect(clampMeetingPromptDelay(Number.POSITIVE_INFINITY)).toBe(DEFAULT_MEETING_PROMPT_DELAY_SECONDS)
	})
})

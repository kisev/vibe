import { invoke } from '@tauri-apps/api/core'

/** Every service the detector can name; matches the Rust `Source` enum's serialized names. */
export const MEETING_SOURCES = ['zoom', 'teams', 'telegram', 'telemost', 'stream', 'meet'] as const

export type MeetingSource = (typeof MEETING_SOURCES)[number]

export interface MeetingPromptState {
	source: MeetingSource
}

export interface MeetingRecordingOptions {
	microphone: boolean
	systemAudio: boolean
}

/** What the detector last observed, mirrored from `meeting_detection_status`. */
export interface MeetingObservation {
	recording: boolean
	source: MeetingSource | null
	/** True when the OS could only say "the microphone is in use", not which process holds it. */
	approximate: boolean
	/** Epoch milliseconds. */
	atMs: number
}

export interface MeetingDetectionStatus {
	enabled: boolean
	running: boolean
	approximate: boolean
	platform: string
	lastObservation: MeetingObservation | null
	promptDelaySeconds: number
}

/** The pause Settings offers, in seconds. */
export const DEFAULT_MEETING_PROMPT_DELAY_SECONDS = 10
export const MIN_MEETING_PROMPT_DELAY_SECONDS = 0
export const MAX_MEETING_PROMPT_DELAY_SECONDS = 120

/** Clamp a typed or stored value to the range the backend accepts; empty input keeps the default. */
export function clampMeetingPromptDelay(value: number): number {
	if (!Number.isFinite(value)) return DEFAULT_MEETING_PROMPT_DELAY_SECONDS
	return Math.min(MAX_MEETING_PROMPT_DELAY_SECONDS, Math.max(MIN_MEETING_PROMPT_DELAY_SECONDS, Math.round(value)))
}

export const getMeetingDetectionEnabled = () => invoke<boolean>('get_meeting_detection_enabled')

export const setMeetingDetectionEnabled = (enabled: boolean) => invoke<void>('set_meeting_detection_enabled', { enabled })

export const getMeetingDetectionStatus = () => invoke<MeetingDetectionStatus>('meeting_detection_status')

export const getMeetingPromptState = () => invoke<MeetingPromptState | null>('get_meeting_prompt_state')

export const dismissMeetingPrompt = () => invoke<void>('dismiss_meeting_prompt')

export const meetingPromptReady = () => invoke<void>('meeting_prompt_ready')

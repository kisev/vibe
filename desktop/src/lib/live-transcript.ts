/**
 * The live transcript of a running recording.
 *
 * The Rust poll returns the newest speech window of the microphone and system tracks, each with
 * times on the recording's clock. This controller turns those overlapping replies into an ordered
 * list of committed utterances: it drops the words a window shares with the one before it, drops
 * the echo between the two tracks, and never lets a slow local model stack another request behind
 * the one still running.
 */

export type LiveSource = 'microphone' | 'system'

export interface LiveWindowSegment {
	source: LiveSource
	/** Seconds on the recording's own clock. */
	start: number
	stop: number
	text: string
}

export interface LiveWindowResponse {
	recordingMs: number
	utterances: LiveWindowSegment[]
	heard: boolean
	busy: boolean
}

export interface LiveUtterance {
	id: number
	text: string
	source: LiveSource
	start: number
	stop: number
	/** Wall-clock ms the text reached the app; the panel's freshness line. */
	committedAt: number
	/** The cheap heuristic saw a question addressed to the person. */
	question: boolean
}

export type LiveTranscriptStatus = 'idle' | 'listening' | 'transcribing' | 'error'

export interface LiveTranscriptState {
	status: LiveTranscriptStatus
	utterances: LiveUtterance[]
	/** Wall-clock ms of the newest committed utterance, null before the first one. */
	lastCommittedAt: number | null
	/** How far into the recording the capture has reached. */
	recordingMs: number
	error: string | null
	requests: number
}

export const EMPTY_LIVE_TRANSCRIPT_STATE: LiveTranscriptState = {
	status: 'idle',
	utterances: [],
	lastCommittedAt: null,
	recordingMs: 0,
	error: null,
	requests: 0,
}

export const DEFAULT_LIVE_CADENCE_MS = 5_000
export const DEFAULT_LIVE_WINDOW_SECONDS = 20
/** A window starts soon after the recording does, then follows the cadence. */
export const DEFAULT_LIVE_INITIAL_DELAY_MS = 2_500
const MAX_UTTERANCES = 300
/** How far back the other track is searched for an echo. */
const CROSS_TRACK_WINDOW_SECONDS = 30
const MAX_CROSS_TRACK_CHARS = 600

function words(text: string): string[] {
	return text.trim().split(/\s+/).filter(Boolean)
}

/** A word without its surrounding punctuation, for comparisons only. */
function wordKey(word: string): string {
	return word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').toLocaleLowerCase()
}

/**
 * Remove the longest suffix of `previous` that also starts `next`. A single shared word is only
 * convincing when it is all the new speech has or it carries meaning of its own; otherwise "and"
 * or "the" at a boundary would swallow the next sentence.
 */
export function dropOverlap(previous: string, next: string): string {
	const before = words(previous)
	const after = words(next)
	if (before.length === 0 || after.length === 0) return next.trim()
	let shared = 0
	const limit = Math.min(before.length, after.length)
	for (let count = 1; count <= limit; count += 1) {
		let matches = true
		for (let index = 0; index < count; index += 1) {
			if (wordKey(before[before.length - count + index]) !== wordKey(after[index])) {
				matches = false
				break
			}
		}
		if (matches) shared = count
	}
	if (shared === 0) return next.trim()
	if (shared === 1 && after.length > 1 && WEAK_BOUNDARY_WORDS.has(wordKey(after[0]))) return next.trim()
	return after.slice(shared).join(' ').trim()
}

/** Function words that genuinely repeat at a boundary without being the same phrase. */
const WEAK_BOUNDARY_WORDS = new Set([
	'a',
	'an',
	'the',
	'and',
	'or',
	'but',
	'so',
	'to',
	'of',
	'in',
	'on',
	'at',
	'for',
	'with',
	'is',
	'are',
	'was',
	'were',
	'be',
	'been',
	'it',
	'this',
	'that',
	'we',
	'i',
	'you',
	'they',
	'he',
	'she',
	'as',
	'by',
	'from',
	'not',
	'no',
	'yes',
	'yeah',
	'ok',
	'okay',
	'well',
	'then',
	'now',
])

const QUESTION_START =
	/^(who|what|when|where|why|how|which|whose|can|could|would|will|should|shall|do|does|did|is|are|was|were|have|has|had|may|might|must|am|кто|что|когда|где|почему|зачем|как|какой|какая|какие|можешь|можете|будешь|будете|сколько|qué|que|quién|quien|cuándo|cuando|dónde|donde|cómo|como|puedes|puede|pourquoi|comment|quand|où|qui|peux|pouvez|was|wie|wann|wo|warum|wer|kann|können|quem|qual|quando|onde|pode|poderia)\b/iu

const SECOND_PERSON =
	/\b(you|your|yours|yourself|yourselves|вы|ты|вас|тебя|ваш|вашему|твой|твоя|тебе|вам|usted|ustedes|tu|tus|vous|votre|vos|du|dein|deine|dir|sie|ihr|euch|você|voce|seu|sua|vocês|tuo|tua|ti|ви|вас|вам|тебе)\b/iu

/**
 * A cheap question detector: interrogative punctuation, or an interrogative opening addressed to
 * the person. It only marks the obvious cases; the assistant prompt makes the final call.
 */
export function looksLikeQuestion(text: string): boolean {
	const trimmed = text.trim()
	if (!trimmed) return false
	if (/[?？]\s*$/.test(trimmed)) return true
	return QUESTION_START.test(trimmed) && SECOND_PERSON.test(trimmed)
}

export interface LiveTranscriptOptions {
	request: (request: { windowSeconds: number; language: string }) => Promise<LiveWindowResponse>
	language?: string
	cadenceMs?: number
	windowSeconds?: number
	initialDelayMs?: number
	maxUtterances?: number
	onChange?: (state: LiveTranscriptState) => void
	now?: () => number
	setTimeoutFn?: typeof setTimeout
	clearTimeoutFn?: typeof clearTimeout
}

export class LiveTranscript {
	private readonly options: Required<Pick<LiveTranscriptOptions, 'cadenceMs' | 'windowSeconds' | 'initialDelayMs' | 'maxUtterances' | 'now'>> &
		LiveTranscriptOptions
	private started = false
	private inFlight = false
	private generation = 0
	private timer: ReturnType<typeof setTimeout> | null = null
	private nextId = 1
	private requests = 0
	private lastText: Record<LiveSource, string> = { microphone: '', system: '' }
	private lastStop: Record<LiveSource, number> = { microphone: -1, system: -1 }
	private state: LiveTranscriptState = { ...EMPTY_LIVE_TRANSCRIPT_STATE }

	constructor(options: LiveTranscriptOptions) {
		this.options = {
			...options,
			cadenceMs: options.cadenceMs ?? DEFAULT_LIVE_CADENCE_MS,
			windowSeconds: options.windowSeconds ?? DEFAULT_LIVE_WINDOW_SECONDS,
			initialDelayMs: options.initialDelayMs ?? DEFAULT_LIVE_INITIAL_DELAY_MS,
			maxUtterances: options.maxUtterances ?? MAX_UTTERANCES,
			now: options.now ?? Date.now,
		}
	}

	get current(): LiveTranscriptState {
		return this.state
	}

	begin() {
		if (this.started) return
		this.started = true
		this.generation += 1
		this.nextId = 1
		this.requests = 0
		this.lastText = { microphone: '', system: '' }
		this.lastStop = { microphone: -1, system: -1 }
		this.patch({ ...EMPTY_LIVE_TRANSCRIPT_STATE, status: 'listening' })
		this.schedule(this.options.initialDelayMs)
	}

	stop() {
		this.started = false
		this.generation += 1
		this.inFlight = false
		this.clearTimer()
		this.lastText = { microphone: '', system: '' }
		this.lastStop = { microphone: -1, system: -1 }
		this.patch({ ...EMPTY_LIVE_TRANSCRIPT_STATE })
	}

	/** One poll. Public so tests and a manual refresh can drive it without waiting on a timer. */
	async poll(): Promise<void> {
		if (!this.started || this.inFlight) return
		this.inFlight = true
		const generation = this.generation
		this.requests += 1
		this.patch({ ...this.state, status: 'transcribing', error: null, requests: this.requests })
		try {
			const response = await this.options.request({
				windowSeconds: this.options.windowSeconds,
				language: this.options.language ?? 'en',
			})
			if (!this.isCurrent(generation)) return
			this.commit(response)
			this.patch({ ...this.state, status: 'listening', recordingMs: Math.max(this.state.recordingMs, response.recordingMs) })
		} catch (error) {
			if (!this.isCurrent(generation)) return
			this.patch({
				...this.state,
				status: 'error',
				error: error instanceof Error ? error.message : String(error),
			})
		} finally {
			if (generation === this.generation) {
				this.inFlight = false
				if (this.started) this.schedule(this.options.cadenceMs)
			}
		}
	}

	private isCurrent(generation: number) {
		return this.started && generation === this.generation
	}

	private schedule(delay: number) {
		this.clearTimer()
		this.timer = (this.options.setTimeoutFn ?? setTimeout)(() => {
			this.timer = null
			void this.poll()
		}, Math.max(0, delay))
	}

	private clearTimer() {
		if (this.timer === null) return
		;(this.options.clearTimeoutFn ?? clearTimeout)(this.timer)
		this.timer = null
	}

	private patch(next: LiveTranscriptState) {
		this.state = next
		this.options.onChange?.(next)
	}

	/** The other side's words close enough to have been the same voice heard twice. */
	private crossTrackText(source: LiveSource, startSeconds: number, extra: LiveUtterance[] = []): string {
		const other = source === 'microphone' ? 'system' : 'microphone'
		const since = startSeconds - CROSS_TRACK_WINDOW_SECONDS
		// A window is committed as one batch, so the lines earlier in this batch must count too.
		const text = [...this.state.utterances, ...extra]
			.filter((utterance) => utterance.source === other && utterance.stop >= since)
			.map((utterance) => utterance.text)
			.join(' ')
		return text.slice(-MAX_CROSS_TRACK_CHARS)
	}

	private commit(response: LiveWindowResponse) {
		if (response.busy) return
		const ordered = [...response.utterances].sort((a, b) => a.start - b.start || a.stop - b.stop)
		const committed: LiveUtterance[] = []
		for (const segment of ordered) {
			if (segment.stop <= this.lastStop[segment.source]) continue
			let text = dropOverlap(this.lastText[segment.source], segment.text)
			// The same remote voice can reach both tracks. The microphone is the person's own side,
			// so an echo of what the system track already committed is dropped here.
			text = dropOverlap(this.crossTrackText(segment.source, segment.start, committed), text)
			text = text.trim()
			if (!text) continue
			this.lastText[segment.source] = segment.text.trim()
			this.lastStop[segment.source] = Math.max(this.lastStop[segment.source], segment.stop)
			committed.push({
				id: this.nextId++,
				text,
				source: segment.source,
				start: segment.start,
				stop: segment.stop,
				committedAt: this.options.now(),
				question: looksLikeQuestion(text),
			})
		}
		if (committed.length === 0) return
		this.patch({
			...this.state,
			utterances: [...this.state.utterances, ...committed].slice(-this.options.maxUtterances),
			lastCommittedAt: committed[committed.length - 1].committedAt,
		})
	}
}

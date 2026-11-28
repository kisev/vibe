import { matchSpeaker, type ConfidenceBand, type Thresholds, type CalibrationKnot } from './speaker-matching'
import { addSample, createProfile, decodeEmbedding, encodeEmbedding, type SpeakerProfile, type SpeakerProfilesFile } from './speaker-profiles'

/**
 * What voice memory remembers about one transcript's speaker, and the policy
 * that turns embeddings into names.
 *
 * A name typed by the user is never replaced. Names the policy filled in are
 * re-evaluated when the transcript is opened, so a changed threshold or a new
 * profile takes effect without a restart. A rejected proposal stays rejected;
 * an accepted one is a user decision and stays too.
 */

export type SpeakerMemoryState = 'auto' | 'confirm' | 'undetermined' | 'accepted' | 'rejected' | 'overridden'

/** How a speaker's current name came to be. */
export type SpeakerNameSource = 'user' | 'auto' | 'confirm'

export interface SpeakerMemoryEntry {
	confidence: number
	band: ConfidenceBand
	state: SpeakerMemoryState
	profileId?: string
	profileName?: string
	/** Temporary excerpt WAV the server wrote, when one exists. */
	excerpt?: string
	runnerUp?: { profileId: string; name: string; confidence: number } | null
	/**
	 * Whether this recording's voice was added to a profile from this transcript. The name alone
	 * does not mean the profile learned the recording, so the panel needs the difference.
	 */
	remembered?: boolean
}

export type SpeakerMemory = Record<number, SpeakerMemoryEntry>
export type SpeakerNameSources = Record<number, SpeakerNameSource>
/** One embedding per one-based speaker id, as the server returned it. */
export type SpeakerEmbeddings = Record<number, number[]>
/** The same vectors in the transcript record's compact form. */
export type StoredSpeakerEmbeddings = Record<number, { embedding: string; dims: number }>

export interface NamingPolicyInput {
	embeddings: SpeakerEmbeddings
	excerpts?: Record<number, string>
	profiles: readonly SpeakerProfile[]
	names?: Record<number, string>
	nameSources?: SpeakerNameSources
	memory?: SpeakerMemory
	thresholds?: Partial<Thresholds>
	calibration?: readonly CalibrationKnot[]
	modelId?: string
}

export interface NamingPolicyResult {
	names: Record<number, string>
	nameSources: SpeakerNameSources
	memory: SpeakerMemory
}

export function applyNamingPolicy(input: NamingPolicyInput): NamingPolicyResult {
	const names: Record<number, string> = { ...input.names }
	const nameSources: SpeakerNameSources = { ...input.nameSources }
	const memory: SpeakerMemory = { ...input.memory }

	for (const [key, embedding] of Object.entries(input.embeddings)) {
		const speaker = Number(key)
		if (!Number.isInteger(speaker) || !Array.isArray(embedding)) continue
		const previous = memory[speaker]
		const excerpt = input.excerpts?.[speaker] ?? previous?.excerpt

		// A rejected proposal or a user decision is not re-litigated on open.
		if (previous?.state === 'rejected') {
			if (nameSources[speaker] !== 'user') delete names[speaker]
			memory[speaker] = { ...previous, excerpt }
			continue
		}
		if (nameSources[speaker] === 'user' || previous?.state === 'accepted') {
			if (names[speaker])
				memory[speaker] = {
					...previous,
					confidence: previous?.confidence ?? 0,
					band: previous?.band ?? 0,
					state: previous?.state === 'accepted' ? 'accepted' : 'overridden',
					excerpt,
				}
			continue
		}

		const match = matchSpeaker(embedding, input.profiles, {
			thresholds: input.thresholds,
			calibration: input.calibration,
			modelId: input.modelId,
		})
		if (match.state === 'undetermined' || !match.profile) {
			delete names[speaker]
			delete nameSources[speaker]
			memory[speaker] = {
				confidence: match.confidence,
				band: match.band,
				state: 'undetermined',
				excerpt,
			}
			continue
		}
		names[speaker] = match.profile.name
		nameSources[speaker] = match.state === 'auto' ? 'auto' : 'confirm'
		memory[speaker] = {
			confidence: match.confidence,
			band: match.band,
			state: match.state,
			profileId: match.profile.id,
			profileName: match.profile.name,
			excerpt,
			runnerUp: match.runnerUp,
			// A sample saved to this profile stays saved even when the naming policy re-runs.
			remembered: previous?.remembered,
		}
	}
	return { names, nameSources, memory }
}

/**
 * The list is fully confirmed when every diarized row carries a user decision:
 * an accepted proposal or a name the user typed, with nothing left
 * undetermined, rejected or waiting for confirmation. An empty list is not
 * confirmed — there is nothing to confirm and nothing to reset.
 */
export function speakerListConfirmed(speakers: readonly number[], memory?: SpeakerMemory, nameSources?: SpeakerNameSources): boolean {
	if (speakers.length === 0) return false
	return speakers.every((speaker) => {
		switch (memory?.[speaker]?.state) {
			case 'accepted':
			case 'overridden':
				return true
			case 'undetermined':
			case 'rejected':
			case 'auto':
			case 'confirm':
				return false
			default:
				// No memory row: the only decision available is a name the user typed.
				return nameSources?.[speaker] === 'user'
		}
	})
}

export interface ResetDeterminationInput {
	embeddings: SpeakerEmbeddings
	excerpts?: Record<number, string>
	profiles: readonly SpeakerProfile[]
	/** The state being reset, so speakers without embeddings keep their names. */
	names?: Record<number, string>
	nameSources?: SpeakerNameSources
	memory?: SpeakerMemory
	thresholds?: Partial<Thresholds>
	calibration?: readonly CalibrationKnot[]
	modelId?: string
}

/**
 * Re-run the determination from the stored embeddings: the rows return to
 * their proposal state against the *current* profiles, so renames, merges and
 * deletions take effect. User decisions are cleared — that is what "reset"
 * means — except for speakers the embeddings cannot speak for, whose names
 * would otherwise be lost with nothing re-computed in their place. No audio
 * is decoded, nothing leaves the device, and the profiles themselves are
 * never modified.
 */
export function resetSpeakerDetermination(input: ResetDeterminationInput): NamingPolicyResult {
	/** The rows the embeddings cannot re-run keep their name and state instead of losing them. */
	const carried = <T>(state: Record<number, T> | undefined): Record<number, T> | undefined => {
		if (!state) return undefined
		const kept: Record<number, T> = {}
		for (const speaker of Object.keys(state).map(Number)) {
			if (!(speaker in input.embeddings)) kept[speaker] = state[speaker]
		}
		return kept
	}
	return applyNamingPolicy({
		embeddings: input.embeddings,
		excerpts: input.excerpts,
		profiles: input.profiles,
		names: carried(input.names),
		nameSources: carried(input.nameSources),
		memory: carried(input.memory),
		thresholds: input.thresholds,
		calibration: input.calibration,
		modelId: input.modelId,
	})
}

/** Confirm the proposed name; the profile link stays. */
export function acceptSpeaker(result: NamingPolicyResult, speaker: number): NamingPolicyResult {
	const entry = result.memory[speaker]
	if (!entry) return result
	return {
		...result,
		memory: { ...result.memory, [speaker]: { ...entry, state: 'accepted' } },
	}
}

/** Reject the proposal: the profile is untouched, the applied name goes away. */
export function rejectSpeaker(result: NamingPolicyResult, speaker: number): NamingPolicyResult {
	const entry = result.memory[speaker]
	if (!entry) return result
	const names = { ...result.names }
	const nameSources = { ...result.nameSources }
	if (nameSources[speaker] !== 'user') {
		delete names[speaker]
		delete nameSources[speaker]
	}
	return {
		names,
		nameSources,
		memory: {
			...result.memory,
			[speaker]: { ...entry, state: 'rejected', profileId: undefined, profileName: undefined },
		},
	}
}

/** Replace a proposed name. The stored profile is not modified; `rememberSpeaker` is the opt-in. */
export function overrideSpeakerName(result: NamingPolicyResult, speaker: number, name: string): NamingPolicyResult {
	const trimmed = name.trim()
	if (!trimmed) return rejectSpeaker(result, speaker)
	const entry = result.memory[speaker]
	return {
		names: { ...result.names, [speaker]: trimmed },
		nameSources: { ...result.nameSources, [speaker]: 'user' },
		memory: {
			...result.memory,
			[speaker]: {
				confidence: entry?.confidence ?? 0,
				band: entry?.band ?? 0,
				state: 'overridden',
				excerpt: entry?.excerpt,
				remembered: entry?.remembered,
			},
		},
	}
}

/** Point a speaker at another profile from the candidate list. */
export function chooseSpeakerProfile(result: NamingPolicyResult, speaker: number, profile: SpeakerProfile): NamingPolicyResult {
	const entry = result.memory[speaker]
	return {
		names: { ...result.names, [speaker]: profile.name },
		nameSources: { ...result.nameSources, [speaker]: 'user' },
		memory: {
			...result.memory,
			[speaker]: {
				confidence: entry?.confidence ?? 0,
				band: entry?.band ?? 0,
				state: 'accepted',
				profileId: profile.id,
				profileName: profile.name,
				excerpt: entry?.excerpt,
				// A different profile has not received this recording's sample yet.
				remembered: entry?.profileId === profile.id ? entry?.remembered : false,
			},
		},
	}
}

export interface RememberResult {
	file: SpeakerProfilesFile
	profileId: string
	/** False when the voice was added to an existing profile. */
	created: boolean
}

/**
 * "Remember this voice": a confirmed profile receives the sample; a name that
 * already exists is extended rather than duplicated; anything else creates one
 * profile. The name is the identity the user gave, not the proposal.
 */
export function rememberSpeaker(
	file: SpeakerProfilesFile,
	input: {
		name: string
		embedding: readonly number[]
		profileId?: string
		speaker?: number
		now?: Date
		id?: string
	},
): RememberResult {
	const byId = input.profileId ? file.profiles.find((profile) => profile.id === input.profileId) : undefined
	if (byId) {
		return { file: addSample(file, byId.id, input.embedding, input.now), profileId: byId.id, created: false }
	}
	const wanted = input.name.trim().toLocaleLowerCase()
	const byName = file.profiles.find((profile) => profile.name.trim().toLocaleLowerCase() === wanted)
	if (byName) {
		return { file: addSample(file, byName.id, input.embedding, input.now), profileId: byName.id, created: false }
	}
	const next = createProfile(file, { name: input.name, embedding: input.embedding, now: input.now, id: input.id })
	const created = next.profiles[next.profiles.length - 1]
	return { file: next, profileId: created.id, created: true }
}

/** Encode server embeddings for the transcript record. */
export function encodeEmbeddings(embeddings: SpeakerEmbeddings): StoredSpeakerEmbeddings {
	const encoded: StoredSpeakerEmbeddings = {}
	for (const [key, vector] of Object.entries(embeddings)) {
		const speaker = Number(key)
		if (!Number.isInteger(speaker) || !Array.isArray(vector) || vector.length === 0) continue
		encoded[speaker] = encodeEmbedding(vector)
	}
	return encoded
}

/** Decode vectors stored in a transcript record, skipping broken samples. */
export function decodeEmbeddings(stored: StoredSpeakerEmbeddings | undefined): SpeakerEmbeddings {
	const decoded: SpeakerEmbeddings = {}
	for (const [key, entry] of Object.entries(stored ?? {})) {
		const speaker = Number(key)
		if (!Number.isInteger(speaker)) continue
		const vector = decodeEmbedding({ ...entry, recordedAt: '' })
		if (vector) decoded[speaker] = vector
	}
	return decoded
}

import type { SpeakerMemory, SpeakerNameSources, StoredSpeakerEmbeddings } from './speaker-memory'
import type { Segment, SpeakerNames } from './transcript'

/**
 * One transcript's speaker state, as the queue job and the saved record hold it.
 * Every field is optional because a transcript may have no voice memory at all.
 */
export interface SpeakerVoiceState {
	segments: Segment[]
	speakerNames?: SpeakerNames
	speakerNameSources?: SpeakerNameSources
	speakerMemory?: SpeakerMemory
	speakerEmbeddings?: StoredSpeakerEmbeddings
	speakerExcerpts?: Record<number, string>
}

/**
 * Folds one diarized speaker into another: diarization can split one person
 * into two slots, and a match on both rows is the signal that they are the
 * same voice. Segments relabel to the surviving id, a user-typed name wins
 * over a matched one, the stronger memory entry survives, and the folded
 * speaker's embedding and excerpt are dropped with its id.
 */
export function mergeSpeakerVoice(state: SpeakerVoiceState, from: number, into: number): SpeakerVoiceState {
	if (from === into) return state
	const relabel = (speaker: number) => (speaker === from ? into : speaker)
	const segments = state.segments.map((segment) => {
		const speaker = segment.speaker == null ? segment.speaker : relabel(segment.speaker)
		const speakers = segment.speakers ? [...new Set(segment.speakers.map(relabel))] : segment.speakers
		if (speaker === segment.speaker && speakers === segment.speakers) return segment
		return { ...segment, speaker, speakers }
	})

	const speakerNames = state.speakerNames ? { ...state.speakerNames } : undefined
	const speakerNameSources = state.speakerNameSources ? { ...state.speakerNameSources } : undefined
	const intoName = speakerNames?.[into]?.trim()
	const fromName = speakerNames?.[from]?.trim()
	const fromIsUser = speakerNameSources?.[from] === 'user'
	const intoIsUser = speakerNameSources?.[into] === 'user'
	if (speakerNames && fromName && (!intoName || (fromIsUser && !intoIsUser))) {
		speakerNames[into] = fromName
		if (speakerNameSources) {
			if (speakerNameSources[from]) speakerNameSources[into] = speakerNameSources[from]
			else delete speakerNameSources[into]
		}
	}
	if (speakerNames) delete speakerNames[from]
	if (speakerNameSources) delete speakerNameSources[from]

	const speakerMemory = state.speakerMemory ? { ...state.speakerMemory } : undefined
	if (speakerMemory) {
		const fromEntry = speakerMemory[from]
		const intoEntry = speakerMemory[into]
		const stronger = !intoEntry ? fromEntry : !fromEntry ? intoEntry : fromEntry.confidence > intoEntry.confidence ? fromEntry : intoEntry
		const remembered = Boolean(fromEntry?.remembered || intoEntry?.remembered)
		if (stronger) speakerMemory[into] = { ...stronger, remembered: remembered || undefined }
		else delete speakerMemory[into]
		delete speakerMemory[from]
	}

	const speakerEmbeddings = state.speakerEmbeddings ? { ...state.speakerEmbeddings } : undefined
	if (speakerEmbeddings) delete speakerEmbeddings[from]
	const speakerExcerpts = state.speakerExcerpts ? { ...state.speakerExcerpts } : undefined
	if (speakerExcerpts) delete speakerExcerpts[from]

	return { segments, speakerNames, speakerNameSources, speakerMemory, speakerEmbeddings, speakerExcerpts }
}

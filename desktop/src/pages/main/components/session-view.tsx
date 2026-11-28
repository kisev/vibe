import { motion } from 'framer-motion'
import { useEffect, useMemo, useState } from 'react'
import { speakerIds } from '~/lib/transcript'
import { useSpeakerProfiles } from '~/lib/use-speaker-profiles'
import { useSession } from '../session'
import { useTranscriptViewOptions, type TranscriptTab } from '../hooks/use-transcript-view'
import BatchBanner from './batch-banner'
import FileQueue from './file-queue'
import MeetingVariantsBar from './meeting-variants'
import { SpeakersPanel } from './speakers-panel'
import TranscriptToolbar from './transcript-toolbar'
import TranscriptView from './transcript-view'
import VariantComparisonDialog from './variant-comparison-dialog'

export default function SessionView() {
	const { queue, summaries } = useSession()
	const [query, setQuery] = useState('')
	const [tab, setTab] = useState<TranscriptTab>('transcript')
	const [speakersOpen, setSpeakersOpen] = useState(false)
	const [comparing, setComparing] = useState(false)
	const options = useTranscriptViewOptions()
	const { profiles } = useSpeakerProfiles()
	// The file rail belongs to a run of several files added in this session. A stored transcript
	// opened beside a running job is a read, and a re-run grows a variant in place — neither
	// should take over the side of the pane.
	const multiple = queue.jobs.filter((job) => !job.hydrated).length > 1
	const selected = queue.selectedJob
	const speakers = useMemo(() => (selected ? speakerIds(selected.segments) : []), [selected])
	const running = selected?.status === 'running'
	const editable = Boolean(selected) && !running && (selected?.status === 'done' || selected?.hydrated === true)

	useEffect(() => {
		setQuery('')
		setTab('transcript')
		setSpeakersOpen(false)
		setComparing(false)
	}, [queue.selectedId])

	// A summary that starts, by hand or on its own, opens its tab once so the text is seen arriving.
	useEffect(() => {
		if (!summaries.showSummary) return
		if (summaries.showSummary === queue.selectedId) setTab('summary')
		summaries.clearShowSummary()
	}, [queue.selectedId, summaries])

	const openSpeakers = () => setSpeakersOpen(true)

	return (
		<motion.div
			initial={{ opacity: 0, y: 8 }}
			animate={{ opacity: 1, y: 0 }}
			transition={{ duration: 0.25, ease: 'easeOut' }}
			className="flex min-h-0 flex-1">
			{multiple && (
				<aside className="hidden w-[264px] shrink-0 border-e border-border md:block">
					<FileQueue />
				</aside>
			)}

			<div className="flex min-h-0 min-w-0 flex-1 flex-col">
				<BatchBanner />
				<MeetingVariantsBar job={selected} onCompare={() => setComparing(true)} />
				<TranscriptToolbar job={selected} query={query} setQuery={setQuery} options={options} tab={tab} setTab={setTab} onOpenSpeakers={openSpeakers} />
				<div className="min-h-0 flex-1">
					{selected && <TranscriptView job={selected} query={query} options={options} tab={tab} onOpenSpeakers={openSpeakers} />}
				</div>
			</div>

			{selected && (
				<SpeakersPanel
					open={speakersOpen}
					onOpenChange={setSpeakersOpen}
					speakers={speakers}
					speakerNames={selected.speakerNames}
					speakerNameSources={selected.speakerNameSources}
					memory={selected.speakerMemory}
					profiles={profiles}
					editable={editable}
					segments={selected.segments}
					mediaPath={selected.path}
					meetingFolder={selected.meeting?.folder}
					hydrated={selected.hydrated === true}
					canReset={Boolean(selected.speakerEmbeddings && Object.keys(selected.speakerEmbeddings).length > 0)}
					onReset={() => void queue.resetSpeakers(selected.id)}
					onAccept={(speaker) => queue.acceptSpeakerMatch(selected.id, speaker)}
					onReject={(speaker) => queue.rejectSpeakerMatch(selected.id, speaker)}
					onRename={(speaker, name) => queue.setSpeakerName(selected.id, speaker, name)}
					onChooseProfile={(speaker, profileId) => void queue.chooseSpeakerProfileFor(selected.id, speaker, profileId)}
					onRemember={(speaker) => queue.rememberVoice(selected.id, speaker)}
					onMerge={(speaker, into) => void queue.mergeVoices(selected.id, speaker, into)}
				/>
			)}

			<VariantComparisonDialog
				open={comparing}
				onOpenChange={setComparing}
				meeting={selected?.meeting}
				variants={selected?.variants}
				activeVariantId={selected?.activeVariantId}
			/>
		</motion.div>
	)
}

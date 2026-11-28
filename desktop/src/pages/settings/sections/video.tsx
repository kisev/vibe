import { useEffect, useState } from 'react'
import { Input } from '~/components/ui/input'
import {
	DEFAULT_VIDEO_BITRATE_KBPS,
	DEFAULT_VIDEO_CODEC,
	DEFAULT_VIDEO_CRF,
	DEFAULT_VIDEO_FRAME_RATE,
	DEFAULT_VIDEO_RESOLUTION,
	VIDEO_FRAME_RATES,
	VIDEO_RESOLUTIONS,
	type VideoResolution,
} from '~/lib/config'
import { CONFIG_KEYS } from '~/lib/config-keys'
import { usePersisted } from '~/lib/config-store'
import { getVideoEncoderOptions, type VideoEncoderOption } from '~/lib/meeting-browser'
import { m } from '~/paraglide/messages.js'
import { SettingsGroup, SettingsNote, SettingsRow, rowControlClass } from './shared'

/** The labels the picker uses for each encoder the backend can report. */
const CODEC_LABELS: Record<string, () => string> = {
	libx264: m.videoCodecSoftware,
	h264_nvenc: m.videoCodecNvenc,
	h264_qsv: m.videoCodecQsv,
	h264_amf: m.videoCodecAmf,
}

const RESOLUTION_LABELS: Record<VideoResolution, () => string> = {
	source: m.videoResolutionSource,
	'1080p': m.videoResolution1080p,
	'720p': m.videoResolution720p,
}

const selectClass = `w-44 cursor-pointer border border-input/60 bg-muted/40 px-2 text-sm text-foreground ${rowControlClass}`

/**
 * The meeting video settings: codec, quality, resolution and frame rate. They are stored under the
 * `recording.video*` keys, read by the browser chrome when a capture starts, and applied by the
 * Rust recorder. Hardware encoders the machine cannot run are hidden rather than offered.
 */
export function VideoRecordingSettings() {
	const [codec, setCodec] = usePersisted<string>(CONFIG_KEYS.videoCodec, DEFAULT_VIDEO_CODEC)
	const [crf, setCrf] = usePersisted<number>(CONFIG_KEYS.videoCrf, DEFAULT_VIDEO_CRF)
	const [bitrate, setBitrate] = usePersisted<number>(CONFIG_KEYS.videoBitrate, DEFAULT_VIDEO_BITRATE_KBPS)
	const [resolution, setResolution] = usePersisted<VideoResolution>(CONFIG_KEYS.videoResolution, DEFAULT_VIDEO_RESOLUTION)
	const [frameRate, setFrameRate] = usePersisted<number>(CONFIG_KEYS.videoFrameRate, DEFAULT_VIDEO_FRAME_RATE)
	const [encoders, setEncoders] = useState<VideoEncoderOption[] | null>(null)

	useEffect(() => {
		let cancelled = false
		getVideoEncoderOptions()
			.then((options) => {
				if (!cancelled) setEncoders(options)
			})
			.catch((reason) => {
				console.error('could not read the video encoders:', reason)
				// An older backend that does not answer still records with the software encoder.
				if (!cancelled) setEncoders([{ id: DEFAULT_VIDEO_CODEC, available: true }])
			})
		return () => {
			cancelled = true
		}
	}, [])

	const hardware = encoders?.filter((option) => option.id !== DEFAULT_VIDEO_CODEC && option.available) ?? []
	// A stored hardware encoder can disappear with a driver or a machine change; fall back
	// instead of leaving the picker on a value it does not offer.
	useEffect(() => {
		if (!encoders || codec === DEFAULT_VIDEO_CODEC) return
		if (!encoders.some((option) => option.id === codec && option.available)) setCodec(DEFAULT_VIDEO_CODEC)
	}, [encoders, codec, setCodec])

	// The fields keep the raw text while being edited and clamp on blur, like the recording limits.
	const [crfDraft, setCrfDraft] = useState(String(crf))
	useEffect(() => setCrfDraft(String(crf)), [crf])
	function commitCrf() {
		const parsed = Number(crfDraft)
		const value = Number.isFinite(parsed) ? Math.min(51, Math.max(0, Math.round(parsed))) : DEFAULT_VIDEO_CRF
		setCrf(value)
		setCrfDraft(String(value))
	}
	const [bitrateDraft, setBitrateDraft] = useState(String(bitrate))
	useEffect(() => setBitrateDraft(String(bitrate)), [bitrate])
	function commitBitrate() {
		const parsed = Number(bitrateDraft)
		const value = Number.isFinite(parsed) ? Math.min(50_000, Math.max(500, Math.round(parsed))) : DEFAULT_VIDEO_BITRATE_KBPS
		setBitrate(value)
		setBitrateDraft(String(value))
	}

	const softwareSelected = codec === DEFAULT_VIDEO_CODEC

	return (
		<SettingsGroup title={m.videoRecording()} description={m.videoRecordingInfo()}>
			<SettingsRow label={m.videoCodec()} hint={m.videoCodecInfo()} description={m.videoCodecExplanation()}>
				<select aria-label={m.videoCodec()} value={codec} onChange={(event) => setCodec(event.target.value)} className={selectClass}>
					<option value={DEFAULT_VIDEO_CODEC}>{m.videoCodecSoftware()}</option>
					{hardware.map((option) => (
						<option key={option.id} value={option.id}>
							{CODEC_LABELS[option.id]?.() ?? option.id}
						</option>
					))}
				</select>
			</SettingsRow>
			{softwareSelected ? (
				<SettingsRow label={m.videoCrf()} hint={m.videoCrfInfo()} description={m.videoCrfExplanation()}>
					<Input
						type="number"
						min={0}
						max={51}
						className="w-20"
						aria-label={m.videoCrf()}
						value={crfDraft}
						onChange={(event) => setCrfDraft(event.target.value)}
						onBlur={commitCrf}
					/>
				</SettingsRow>
			) : (
				<SettingsRow label={m.videoBitrate()} hint={m.videoBitrateInfo()} description={m.videoBitrateExplanation()}>
					<Input
						type="number"
						min={500}
						max={50_000}
						step={500}
						className="w-24"
						aria-label={m.videoBitrate()}
						value={bitrateDraft}
						onChange={(event) => setBitrateDraft(event.target.value)}
						onBlur={commitBitrate}
					/>
				</SettingsRow>
			)}
			<SettingsRow label={m.videoResolution()} hint={m.videoResolutionInfo()} description={m.videoResolutionExplanation()}>
				<select
					aria-label={m.videoResolution()}
					value={resolution}
					onChange={(event) => setResolution(event.target.value as VideoResolution)}
					className={selectClass}>
					{VIDEO_RESOLUTIONS.map((value) => (
						<option key={value} value={value}>
							{RESOLUTION_LABELS[value]()}
						</option>
					))}
				</select>
			</SettingsRow>
			<SettingsRow label={m.videoFrameRate()} hint={m.videoFrameRateInfo()} description={m.videoFrameRateExplanation()}>
				<select
					aria-label={m.videoFrameRate()}
					value={frameRate}
					onChange={(event) => setFrameRate(Number(event.target.value))}
					className={selectClass}>
					{VIDEO_FRAME_RATES.map((value) => (
						<option key={value} value={value}>
							{m.videoFps({ value })}
						</option>
					))}
				</select>
			</SettingsRow>
			{encoders && hardware.length === 0 && <SettingsNote>{m.videoHardwareUnavailable()}</SettingsNote>}
			<SettingsNote>{m.videoContainerNote()}</SettingsNote>
		</SettingsGroup>
	)
}

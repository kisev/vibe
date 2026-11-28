import { invoke } from '@tauri-apps/api/core'
import { platform } from '@tauri-apps/plugin-os'
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import ShortcutRecorder from '~/components/shortcut-recorder'
import { Input } from '~/components/ui/input'
import { MeetingServiceIcons } from '~/components/meeting-service-icons'
import { Button } from '~/components/ui/button'
import { Switch } from '~/components/ui/switch'
import { getDefaultRecordingShortcut } from '~/lib/config'
import { CONFIG_KEYS } from '~/lib/config-keys'
import { usePersisted } from '~/lib/config-store'
import {
	clampMeetingPromptDelay,
	DEFAULT_MEETING_PROMPT_DELAY_SECONDS,
	getMeetingDetectionStatus,
	MAX_MEETING_PROMPT_DELAY_SECONDS,
	MIN_MEETING_PROMPT_DELAY_SECONDS,
	type MeetingDetectionStatus,
	type MeetingSource,
} from '~/lib/meeting-prompt'
import { clampLongSilenceMinutes, DEFAULT_LONG_SILENCE_MINUTES, MAX_LONG_SILENCE_MINUTES, MIN_LONG_SILENCE_MINUTES } from '~/lib/recording-limits'
import type { PermissionStatus } from '~/lib/permissions'
import { m } from '~/paraglide/messages.js'
import { useRecordingShortcut } from '~/providers/recording-shortcut'
import { usePreferenceProvider } from '~/providers/preference'
import { MeetingBrowserSettings } from './meeting-browser'
import { VideoRecordingSettings } from './video'
import { SettingsGroup, SettingsRow } from './shared'

type PermissionKind = 'microphone' | 'system_audio'

const statusLabels: Record<PermissionStatus, () => string> = {
	granted: m.permissionGranted,
	denied: m.permissionDenied,
	not_determined: m.permissionNotDetermined,
	restricted: m.permissionRestricted,
	not_applicable: m.permissionNotApplicable,
}

export function normalizePermissionStatus(value: PermissionStatus | boolean): PermissionStatus {
	if (typeof value === 'boolean') return value ? 'granted' : 'denied'
	return value
}

function PermissionRow({ kind, label, hint, description }: { kind: PermissionKind; label: string; hint: string; description: string }) {
	const [status, setStatus] = useState<PermissionStatus | null>(null)
	const [checking, setChecking] = useState(true)
	const statusCommand = kind === 'microphone' ? 'get_microphone_permission_status' : 'get_system_audio_permission_status'
	const requestCommand = kind === 'microphone' ? 'request_microphone_permission' : 'request_system_audio_permission'
	const settingsCommand = kind === 'microphone' ? 'open_microphone_settings' : 'open_system_audio_settings'

	const refresh = useCallback(async () => {
		setChecking(true)
		try {
			setStatus(await invoke<PermissionStatus>(statusCommand))
		} catch (error) {
			console.error(`Could not check ${kind} permission:`, error)
			setStatus(null)
		} finally {
			setChecking(false)
		}
	}, [kind, statusCommand])

	useEffect(() => {
		void refresh()
		window.addEventListener('focus', refresh)
		return () => window.removeEventListener('focus', refresh)
	}, [refresh])

	async function requestAccess() {
		setChecking(true)
		try {
			const result = await invoke<PermissionStatus | boolean>(requestCommand)
			setStatus(normalizePermissionStatus(result))
		} catch (error) {
			console.error(`Could not request ${kind} permission:`, error)
			toast.error(m.permissionCheckFailed(), { description: String(error) })
		} finally {
			setChecking(false)
		}
	}

	async function openSettings() {
		try {
			await invoke(settingsCommand)
		} catch (error) {
			console.error(`Could not open ${kind} settings:`, error)
			toast.error(m.permissionCheckFailed(), { description: String(error) })
		}
	}

	const showSettings = status === 'denied' || status === 'restricted'
	// The system-audio preflight API cannot distinguish "never asked" from denied, so keep the
	// request action available there; a denied microphone has a precise status and goes to Settings.
	const showRequest = status === 'not_determined' || status === null || (kind === 'system_audio' && status === 'denied')

	return (
		<SettingsRow label={label} hint={hint} description={description}>
			<span className="text-xs text-muted-foreground">
				{checking ? m.permissionChecking() : status ? statusLabels[status]() : m.permissionCheckFailed()}
			</span>
			{showRequest && (
				<Button variant="outline" size="sm" disabled={checking} onClick={requestAccess}>
					{m.requestPermission()}
				</Button>
			)}
			{showSettings && (
				<Button variant="outline" size="sm" disabled={checking} onClick={openSettings}>
					{m.openSystemSettings()}
				</Button>
			)}
		</SettingsRow>
	)
}

/**
 * Google Meet is recognised by reading the browser's window title, which macOS gates behind Screen
 * Recording. Zoom and Teams come from the process list and work without it, so this never blocks
 * the feature — it says which half is missing, and offers the one place that can fix it.
 */
function MeetPermissionRow({ enabled }: { enabled: boolean }) {
	const [status, setStatus] = useState<PermissionStatus | null>(null)

	const refresh = useCallback(async () => {
		try {
			setStatus(await invoke<PermissionStatus>('get_screen_recording_permission_status'))
		} catch (error) {
			console.error('Could not check screen recording permission:', error)
			setStatus(null)
		}
	}, [])

	useEffect(() => {
		if (!enabled) return
		void refresh()
		// macOS reports the new answer only once the app is focused again after a grant.
		window.addEventListener('focus', refresh)
		return () => window.removeEventListener('focus', refresh)
	}, [enabled, refresh])

	// The prompt only ever appears once per app; asking on enable is the single chance to show it.
	useEffect(() => {
		if (!enabled || status !== 'not_determined') return
		void invoke<PermissionStatus>('request_screen_recording_permission')
			.then(setStatus)
			.catch((error) => console.error('Could not request screen recording permission:', error))
	}, [enabled, status])

	if (!enabled || status === null || status === 'granted' || status === 'not_applicable') return null

	return (
		<SettingsRow label={m.meetPermission()} hint={m.meetPermissionInfo()} description={m.meetPermissionExplanation()}>
			<button
				type="button"
				onClick={() => void invoke('open_screen_recording_settings')}
				className="cursor-pointer text-xs font-medium text-primary underline-offset-4 hover:underline">
				{m.openSystemSettings()}
			</button>
		</SettingsRow>
	)
}

const MEETING_SOURCE_NAMES: Record<MeetingSource, string> = {
	zoom: 'Zoom',
	teams: 'Microsoft Teams',
	telegram: 'Telegram',
	telemost: 'Telemost',
	stream: 'Microsoft Stream',
	meet: 'Google Meet',
}

function observationText(status: MeetingDetectionStatus): string {
	const observed = status.lastObservation
	if (!observed) return m.meetingDetectionNothingYet()
	const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(observed.atMs))
	const source = observed.source ? MEETING_SOURCE_NAMES[observed.source] : null
	return source ? m.meetingDetectionLastSaw({ source, time }) : m.meetingDetectionLastObserved({ time })
}

/**
 * The diagnostics half of the detection setting: whether the worker runs, what it last saw and
 * when, and a one-click way to the log that recorded the rest. Without this, "it did not fire" is
 * a guess; with it, the reason is visible in the app.
 */
function DetectionStatusRow({ enabled }: { enabled: boolean }) {
	const [status, setStatus] = useState<MeetingDetectionStatus | null>(null)

	const refresh = useCallback(async () => {
		try {
			setStatus(await getMeetingDetectionStatus())
		} catch (error) {
			console.error('Could not read the meeting detection status:', error)
			setStatus(null)
		}
	}, [])

	useEffect(() => {
		if (!enabled) {
			setStatus(null)
			return
		}
		void refresh()
		// The detector runs in a background thread; a slow poll keeps the last observation close
		// without opening a stream of events that only this section consumes.
		const interval = window.setInterval(refresh, 5_000)
		window.addEventListener('focus', refresh)
		return () => {
			window.clearInterval(interval)
			window.removeEventListener('focus', refresh)
		}
	}, [enabled, refresh])

	return (
		<SettingsRow
			label={m.meetingDetectionStatus()}
			hint={status ? `${observationText(status)}${status.approximate ? ` ${m.meetingDetectionApproximate()}` : ''}` : m.meetingDetectionNothingYet()}>
			<div className="flex items-center gap-2">
				<span className="text-xs text-muted-foreground">{enabled && status?.running ? m.meetingDetectionRunning() : m.meetingDetectionStopped()}</span>
				<Button variant="outline" size="sm" onClick={() => void invoke('show_log_path')}>
					{m.meetingDetectionShowLog()}
				</Button>
			</div>
		</SettingsRow>
	)
}

export function RecordingSection() {
	const shortcut = useRecordingShortcut()
	const { meetingDetectionEnabled, setMeetingDetectionEnabled, autoTranscribeAfterRecording, setAutoTranscribeAfterRecording } = usePreferenceProvider()
	const isMacOS = platform() === 'macos'
	const [silenceMinutes, setSilenceMinutes] = usePersisted<number>(CONFIG_KEYS.longSilenceMinutes, DEFAULT_LONG_SILENCE_MINUTES)
	const [promptDelay, setPromptDelay] = usePersisted<number>(CONFIG_KEYS.meetingPromptDelaySeconds, DEFAULT_MEETING_PROMPT_DELAY_SECONDS)
	const [promptDelayDraft, setPromptDelayDraft] = useState(String(promptDelay))
	useEffect(() => setPromptDelayDraft(String(promptDelay)), [promptDelay])
	const commitPromptDelay = useCallback(() => {
		// An emptied field returns to the default instead of silently meaning "no pause".
		const seconds = promptDelayDraft.trim() === '' ? DEFAULT_MEETING_PROMPT_DELAY_SECONDS : clampMeetingPromptDelay(Number(promptDelayDraft))
		setPromptDelay(seconds)
		setPromptDelayDraft(String(seconds))
	}, [promptDelayDraft, setPromptDelay])
	// The field keeps the raw text so it can be cleared mid-edit; the value is clamped on blur.
	const [silenceDraft, setSilenceDraft] = useState(String(silenceMinutes))
	useEffect(() => setSilenceDraft(String(silenceMinutes)), [silenceMinutes])
	const commitSilenceMinutes = useCallback(() => {
		const minutes = clampLongSilenceMinutes(Number(silenceDraft))
		setSilenceMinutes(minutes)
		setSilenceDraft(String(minutes))
	}, [silenceDraft, setSilenceMinutes])

	return (
		<div className="space-y-6">
			<MeetingBrowserSettings />
			<VideoRecordingSettings />

			<SettingsGroup title={m.meetingDetection()}>
				<SettingsRow
					label={<MeetingServiceIcons label={m.supportedMeetingServices()} />}
					hint={m.meetingDetectionInfo()}
					description={m.meetingDetectionExplanation()}>
					<Switch checked={meetingDetectionEnabled} onCheckedChange={setMeetingDetectionEnabled} aria-label={m.meetingDetection()} />
				</SettingsRow>
				<SettingsRow label={m.meetingDetectionDelay()} hint={m.meetingDetectionDelayInfo()} description={m.meetingDetectionDelayExplanation()}>
					<Input
						type="number"
						min={MIN_MEETING_PROMPT_DELAY_SECONDS}
						max={MAX_MEETING_PROMPT_DELAY_SECONDS}
						className="w-20"
						aria-label={m.meetingDetectionDelay()}
						value={promptDelayDraft}
						onChange={(event) => setPromptDelayDraft(event.target.value)}
						onBlur={commitPromptDelay}
					/>
				</SettingsRow>
				<DetectionStatusRow enabled={meetingDetectionEnabled} />
				<MeetPermissionRow enabled={meetingDetectionEnabled} />
			</SettingsGroup>

			<SettingsGroup title={m.recordingControls()}>
				<SettingsRow
					label={m.autoTranscribeAfterRecording()}
					hint={m.autoTranscribeAfterRecordingInfo()}
					description={m.autoTranscribeAfterRecordingExplanation()}>
					<Switch
						checked={autoTranscribeAfterRecording}
						onCheckedChange={setAutoTranscribeAfterRecording}
						aria-label={m.autoTranscribeAfterRecording()}
					/>
				</SettingsRow>
				<SettingsRow label={m.recordingShortcutEnabled()} hint={m.recordingShortcutEnabledInfo()} description={m.recordingShortcutEnabledExplanation()}>
					<Switch checked={shortcut.recordingShortcutEnabled} onCheckedChange={shortcut.setRecordingShortcutEnabled} />
				</SettingsRow>
				{shortcut.recordingShortcutEnabled && (
					<SettingsRow label={m.recordingShortcut()} hint={m.recordingShortcutInfo()} description={m.recordingShortcutExplanation()}>
						<ShortcutRecorder
							value={shortcut.recordingShortcut}
							onChange={shortcut.setRecordingShortcut}
							defaultValue={getDefaultRecordingShortcut()}
							onCapturingChange={shortcut.setRecordingShortcutCapturing}
						/>
					</SettingsRow>
				)}
				<SettingsRow label={m.recordingSilenceMinutes()} hint={m.recordingSilenceMinutesInfo()} description={m.recordingSilenceMinutesExplanation()}>
					<Input
						type="number"
						min={MIN_LONG_SILENCE_MINUTES}
						max={MAX_LONG_SILENCE_MINUTES}
						className="w-20"
						aria-label={m.recordingSilenceMinutes()}
						value={silenceDraft}
						onChange={(event) => setSilenceDraft(event.target.value)}
						onBlur={commitSilenceMinutes}
					/>
				</SettingsRow>
			</SettingsGroup>

			{isMacOS && (
				<SettingsGroup title={m.recordingPermissions()}>
					<PermissionRow
						kind="microphone"
						label={m.microphonePermission()}
						hint={m.microphonePermissionInfo()}
						description={m.microphonePermissionExplanation()}
					/>
					<PermissionRow
						kind="system_audio"
						label={m.systemAudioPermission()}
						hint={m.systemAudioPermissionInfo()}
						description={m.systemAudioPermissionExplanation()}
					/>
				</SettingsGroup>
			)}
		</div>
	)
}

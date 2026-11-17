import { emit } from '@tauri-apps/api/event'
import { invoke } from '@tauri-apps/api/core'
import { useCallback, useContext, useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { AudioDevice } from '~/lib/audio'
import { CONFIG_KEYS } from '~/lib/config-keys'
import { usePersisted } from '~/lib/config-store'
import { resolveConfiguredSelection } from '~/lib/device-selection'
import { KEEP_AWAKE, startKeepAwake, stopKeepAwake } from '~/lib/keep-awake'
import { m } from '~/paraglide/messages.js'
import { ensureSystemAudioPermission } from '~/lib/permissions'
import { ErrorModalContext } from '~/providers/error-modal'
import { usePreferenceProvider } from '~/providers/preference'

/** A resolved device set, as returned by a refresh: what a run started right after it must use. */
export interface ResolvedDevices {
	inputs: AudioDevice[]
	outputs: AudioDevice[]
	inputUnavailableNames: string[]
	outputUnavailableNames: string[]
	/** The first input/output, kept for single-device surfaces (the chrome's compact label). */
	input: AudioDevice | null
	output: AudioDevice | null
	inputUnavailableName: string | null
	outputUnavailableName: string | null
}

interface DeviceFailure {
	id: string
	name: string
	reason: string
}

interface ValidateResponse {
	failed: DeviceFailure[]
}

export function useRecording(onBeforeStart: () => void) {
	const preference = usePreferenceProvider()
	const { setState: setErrorModal } = useContext(ErrorModalContext)
	const [devices, setDevices] = useState<AudioDevice[]>([])
	// Selections persist by device name: enumeration ids are indexes and shuffle when
	// hardware is plugged or unplugged, so a saved id can silently rebind to a different
	// device. Names are stable for the hardware people pin (camera mics, headsets).
	const [savedInputDeviceNames, setSavedInputDeviceNames] = usePersisted<string[] | null>(CONFIG_KEYS.inputDeviceNames, null)
	const [savedOutputDeviceNames, setSavedOutputDeviceNames] = usePersisted<string[] | null>(CONFIG_KEYS.outputDeviceNames, null)
	const [hiddenInputDevices, setHiddenInputDevices] = usePersisted<string[]>(CONFIG_KEYS.hiddenInputDevices, [])
	const [hiddenOutputDevices, setHiddenOutputDevices] = usePersisted<string[]>(CONFIG_KEYS.hiddenOutputDevices, [])
	const [inputDevices, setInputDevicesState] = useState<AudioDevice[]>([])
	const [outputDevices, setOutputDevicesState] = useState<AudioDevice[]>([])
	// Pinned devices that are absent right now: the pins stay visible and are re-selected the
	// moment they reappear. Recording is blocked while any of them is missing.
	const [inputUnavailableNames, setInputUnavailableNames] = useState<string[]>([])
	const [outputUnavailableNames, setOutputUnavailableNames] = useState<string[]>([])
	/** What the running recording actually opened; empty for a run another surface started. */
	const [recordingDevices, setRecordingDevices] = useState<AudioDevice[]>([])
	const [isRecording, setIsRecording] = useState(false)
	/**
	 * Whether this hook started the running recording. An adopted run (the meeting chrome starts
	 * the same recorder) has a recording state but not necessarily this hook's device knowledge,
	 * so a reporter must not name devices it did not resolve.
	 */
	const [ownsRecording, setOwnsRecording] = useState(false)
	// When the running recording began, so a remounted indicator keeps its clock and its silence
	// window instead of restarting them. Null whenever no recording is active.
	const [recordingStartedAt, setRecordingStartedAt] = useState<number | null>(null)
	const [recordingName, setRecordingName] = useState('')

	useEffect(() => {
		if (!isRecording) setRecordingStartedAt(null)
	}, [isRecording])

	const inputDevice = inputDevices[0] ?? null
	const outputDevice = outputDevices[0] ?? null

	function persistInputDevices(next: AudioDevice[]) {
		setInputDevicesState(next)
		setInputUnavailableNames([])
		setSavedInputDeviceNames(next.map((device) => device.name))
	}

	function persistOutputDevices(next: AudioDevice[]) {
		setOutputDevicesState(next)
		setOutputUnavailableNames([])
		setSavedOutputDeviceNames(next.map((device) => device.name))
	}

	function setInputDevices(next: AudioDevice[]) {
		persistInputDevices(next)
	}

	function setOutputDevices(next: AudioDevice[]) {
		persistOutputDevices(next)
	}

	/** Toggle one device in the set: the picker's multi-select gesture. */
	function toggleInputDevice(device: AudioDevice) {
		const selected = inputDevices.some((candidate) => candidate.name === device.name)
		persistInputDevices(selected ? inputDevices.filter((candidate) => candidate.name !== device.name) : [...inputDevices, device])
	}

	function toggleOutputDevice(device: AudioDevice) {
		const selected = outputDevices.some((candidate) => candidate.name === device.name)
		persistOutputDevices(selected ? outputDevices.filter((candidate) => candidate.name !== device.name) : [...outputDevices, device])
	}

	function hideInputDevice(device: AudioDevice) {
		setHiddenInputDevices((previous) => (previous.includes(device.name) ? previous : [...previous, device.name]))
		setInputDevicesState((previous) => previous.filter((candidate) => candidate.name !== device.name))
	}

	function hideOutputDevice(device: AudioDevice) {
		setHiddenOutputDevices((previous) => (previous.includes(device.name) ? previous : [...previous, device.name]))
		setOutputDevicesState((previous) => previous.filter((candidate) => candidate.name !== device.name))
	}

	/** Un-hide by name and select it again; a still-absent device becomes the unavailable pin. */
	function restoreInputDevice(name: string) {
		setHiddenInputDevices((previous) => previous.filter((hidden) => hidden !== name))
		const device = devices.find((candidate) => candidate.isInput && candidate.name === name)
		if (device) persistInputDevices([...inputDevices.filter((candidate) => candidate.name !== name), device])
		else setInputUnavailableNames((previous) => (previous.includes(name) ? previous : [...previous, name]))
	}

	function restoreOutputDevice(name: string) {
		setHiddenOutputDevices((previous) => previous.filter((hidden) => hidden !== name))
		const device = devices.find((candidate) => !candidate.isInput && candidate.name === name)
		if (device) persistOutputDevices([...outputDevices.filter((candidate) => candidate.name !== name), device])
		else setOutputUnavailableNames((previous) => (previous.includes(name) ? previous : [...previous, name]))
	}

	const loadAudioDevices = useCallback(async (): Promise<ResolvedDevices | null> => {
		try {
			const newDevices = await invoke<AudioDevice[]>('get_audio_devices')
			const input = resolveConfiguredSelection(newDevices, 'input')
			const output = resolveConfiguredSelection(newDevices, 'output')
			const resolved: ResolvedDevices = {
				inputs: input.devices,
				outputs: output.devices,
				inputUnavailableNames: input.unavailableNames,
				outputUnavailableNames: output.unavailableNames,
				input: input.devices[0] ?? null,
				output: output.devices[0] ?? null,
				inputUnavailableName: input.unavailableNames[0] ?? null,
				outputUnavailableName: output.unavailableNames[0] ?? null,
			}
			setInputDevicesState(resolved.inputs)
			setInputUnavailableNames(resolved.inputUnavailableNames)
			setOutputDevicesState(resolved.outputs)
			setOutputUnavailableNames(resolved.outputUnavailableNames)
			setDevices(newDevices)
			// Returned so a caller that just refreshed (the meeting gate, startRecord) can use the
			// fresh devices instead of the state set from the render that is still stale.
			return resolved
		} catch (error) {
			// The pickers keep the last snapshot: a refused enumeration (a busy audio subsystem, or
			// cpal failing) must not surface as an unhandled rejection with no trace.
			console.error('get_audio_devices failed:', error)
			return null
		}
	}, [savedInputDeviceNames, savedOutputDeviceNames, hiddenInputDevices, hiddenOutputDevices])

	useEffect(() => {
		if (preference.homeTab === 'record') void loadAudioDevices()
	}, [preference.homeTab, loadAudioDevices])

	// Devices come and go while the app runs; cpal reports no hot-plug events, so the
	// snapshot refreshes whenever the record tab regains focus, and the pickers ask for a
	// refresh when they open. A plugged-in device shows up without an app restart.
	useEffect(() => {
		if (preference.homeTab !== 'record') return
		const onFocus = () => void loadAudioDevices()
		window.addEventListener('focus', onFocus)
		return () => window.removeEventListener('focus', onFocus)
	}, [preference.homeTab, loadAudioDevices])

	/**
	 * True when this call actually started the recorder; false when a guard blocked it. A caller
	 * that already refreshed (the meeting gate) can pass the resolved devices; without them this
	 * re-resolves first, so a device plugged in since the last snapshot is the one captured.
	 */
	async function startRecord(resolvedDevices?: ResolvedDevices | null): Promise<boolean> {
		// undefined = no fresh resolution supplied; null = a refresh was attempted and failed,
		// which keeps the last known state instead of guessing again.
		const resolved = resolvedDevices === undefined ? await loadAudioDevices() : resolvedDevices
		const inputs = resolved ? resolved.inputs : inputDevices
		const outputs = resolved ? resolved.outputs : outputDevices
		// A pinned device that is missing blocks the run loudly instead of letting it fall
		// through to some other device or to a silent "none".
		const missing = resolved
			? [...resolved.inputUnavailableNames, ...resolved.outputUnavailableNames]
			: [...inputUnavailableNames, ...outputUnavailableNames]
		if (missing.length) {
			setErrorModal?.({ log: missing.map((name) => m.pinnedDeviceMissing({ name })).join('\n'), open: true })
			return false
		}
		let selectedDevices = [...inputs, ...outputs]
		if (selectedDevices.length === 0) {
			toast.error(m.noDevicesSelected())
			return false
		}
		// On macOS the system-audio permission must be granted before probing a loopback; without
		// it every output fails validation and would be dropped from a run the user just allowed.
		if (outputs.length > 0 && !(await ensureSystemAudioPermission())) return false

		// Open every selected device before starting: a device that fails is named and excluded,
		// instead of a run that quietly misses one side of the meeting.
		try {
			const validation = await invoke<ValidateResponse>('validate_recording_devices', { devices: selectedDevices })
			if (validation.failed.length > 0) {
				const failedIds = new Set(validation.failed.map((failure) => failure.id))
				for (const failure of validation.failed) {
					toast.warning(m.recordingDeviceFailed({ name: failure.name }), { description: failure.reason })
				}
				selectedDevices = selectedDevices.filter((device) => !failedIds.has(device.id))
				setInputDevicesState((previous) => previous.filter((device) => !failedIds.has(device.id)))
				setOutputDevicesState((previous) => previous.filter((device) => !failedIds.has(device.id)))
				if (selectedDevices.length === 0) {
					toast.error(m.noDevicesSelected())
					return false
				}
			}
		} catch (error) {
			// Validation is a preflight; an older backend or a transient probe failure must not
			// keep a working selection from recording. start_record still excludes what it cannot open.
			console.error('validate_recording_devices failed:', error)
		}

		startKeepAwake(KEEP_AWAKE.record)
		onBeforeStart()
		setIsRecording(true)
		setOwnsRecording(true)
		try {
			await invoke('start_record', {
				devices: selectedDevices,
				recordingName: recordingName.trim() || null,
			})
			setRecordingDevices(selectedDevices)
			setRecordingStartedAt(Date.now())
			return true
		} catch (error) {
			stopKeepAwake(KEEP_AWAKE.record)
			setIsRecording(false)
			setOwnsRecording(false)
			console.error('startRecord error: ', error)
			setErrorModal?.({ log: String(error), open: true })
			// The device set may have changed under us; refresh before the next attempt.
			void loadAudioDevices()
			return false
		}
	}

	/**
	 * Adopt a recording this hook did not start (the meeting chrome starts the same recorder).
	 * Keeps one flag and one start time for every surface showing the recorder; a re-report of the
	 * run already known must not restart its clock.
	 */
	const adoptRecording = useCallback((active: boolean, startedAt: number | null) => {
		setIsRecording(active)
		setRecordingStartedAt((previous) => (active ? (previous ?? startedAt) : null))
		setOwnsRecording(false)
		if (!active) setRecordingDevices([])
	}, [])

	/** One way for a surface to end a run: the recorder's own list must not outlive it. */
	const setRecordingActive = useCallback((value: boolean) => {
		setIsRecording(value)
		if (!value) {
			setRecordingDevices([])
			setOwnsRecording(false)
			setRecordingStartedAt(null)
		}
	}, [])

	/** False when the backend refused the stop, so the caller can drop its own pending state. */
	async function stopRecord(): Promise<boolean> {
		try {
			await emit('stop_record')
			return true
		} catch (error) {
			stopKeepAwake(KEEP_AWAKE.record)
			setIsRecording(false)
			console.error('stopRecord error: ', error)
			setErrorModal?.({ log: String(error), open: true })
			return false
		}
	}

	return {
		devices,
		setDevices,
		inputDevices,
		outputDevices,
		selectedDevices: [...inputDevices, ...outputDevices],
		inputDevice,
		outputDevice,
		inputUnavailableNames,
		outputUnavailableNames,
		inputUnavailableName: inputUnavailableNames[0] ?? null,
		outputUnavailableName: outputUnavailableNames[0] ?? null,
		hiddenInputDevices,
		hiddenOutputDevices,
		hideInputDevice,
		hideOutputDevice,
		restoreInputDevice,
		restoreOutputDevice,
		/** Re-enumerate and re-resolve the selection; returns the fresh devices, or null on failure. */
		refreshDevices: loadAudioDevices,
		isRecording,
		setIsRecording: setRecordingActive,
		/** True while this hook's own run (not one adopted from another surface) is active. */
		ownsRecording: isRecording && ownsRecording,
		/** Epoch ms the running recording began; null when idle. */
		startedAt: recordingStartedAt,
		/** The devices the running recording opened, in capture order. */
		recordingDevices,
		recordingName,
		setRecordingName,
		setInputDevices,
		setOutputDevices,
		toggleInputDevice,
		toggleOutputDevice,
		startRecord,
		stopRecord,
		adoptRecording,
	}
}

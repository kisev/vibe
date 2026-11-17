import type { AudioDevice } from './audio'
import { CONFIG_KEYS } from './config-keys'
import { readConfig, writeConfig } from './config-store'

export interface ResolvedSelection {
	/** The device matching the saved name, the default device when nothing is saved, or null. */
	device: AudioDevice | null
	/** The saved name when it names a device that is absent right now; the pin stays visible. */
	unavailableName: string | null
}

/** Several saved names resolved at once: the multi-device shape the recorder now captures. */
export interface ResolvedSelections {
	/** Every present, visible device in the saved order. */
	devices: AudioDevice[]
	/** Saved names whose device is absent right now, in the saved order. */
	unavailableNames: string[]
}

/**
 * Match a saved selection against the current device snapshot by name.
 *
 * Enumeration ids are indexes and change when devices are plugged or unplugged, so they
 * are never used for matching. `null` means nothing is stored and the system default applies;
 * an empty name is what both pickers persist for an explicit "None", so it resolves to no
 * device rather than back to the default. A saved name the user has hidden is treated as no
 * selection rather than unavailable — hiding is deliberate, not a plug event.
 */
export function resolveSelection(devices: AudioDevice[], savedName: string | null, hiddenNames: string[]): ResolvedSelection {
	if (savedName === null) {
		return { device: devices.find((device) => device.isDefault) ?? null, unavailableName: null }
	}
	if (savedName === '') {
		return { device: null, unavailableName: null }
	}
	if (hiddenNames.includes(savedName)) {
		return { device: null, unavailableName: null }
	}
	const device = devices.find((candidate) => candidate.name === savedName) ?? null
	return { device, unavailableName: device ? null : savedName }
}

/**
 * Resolve every saved name of one direction. `null` keeps the single-device default rule: nothing
 * stored means "use the system default", not "capture nothing". An empty list is the explicit
 * "None" the picker persists, and stays empty.
 */
export function resolveSelections(devices: AudioDevice[], savedNames: string[] | null, hiddenNames: string[]): ResolvedSelections {
	if (savedNames === null) {
		const fallback = resolveSelection(devices, null, hiddenNames)
		return { devices: fallback.device ? [fallback.device] : [], unavailableNames: [] }
	}
	const resolved: ResolvedSelections = { devices: [], unavailableNames: [] }
	for (const name of savedNames) {
		const selection = resolveSelection(devices, name, hiddenNames)
		if (selection.device) resolved.devices.push(selection.device)
		else if (selection.unavailableName) resolved.unavailableNames.push(selection.unavailableName)
	}
	return resolved
}

/** One direction's configured selection, with the stored values the callers also need to report. */
export interface ConfiguredSelection extends ResolvedSelection {
	/** The stored pin, for copy that has to name it. */
	savedName: string | null
	/** The visible first selected device, for single-device consumers (dictation, the shortcut). */
	device: AudioDevice | null
	/** Every resolved device of this direction. */
	devices: AudioDevice[]
	/** Every saved name of this direction, so copy can name all the absent pins. */
	savedNames: string[] | null
	/** Every saved name that is absent right now. */
	unavailableNames: string[]
	/** The hidden names of this direction, for the picker's restore section. */
	hiddenNames: string[]
}

function deviceNamesKey(type: 'input' | 'output') {
	return type === 'input' ? CONFIG_KEYS.inputDeviceNames : CONFIG_KEYS.outputDeviceNames
}

function legacyDeviceNameKey(type: 'input' | 'output') {
	return type === 'input' ? CONFIG_KEYS.inputDeviceName : CONFIG_KEYS.outputDeviceName
}

/**
 * Move a pre-multi-device selection onto the list keys, once. A missing legacy value means
 * "never chose", which stays missing so the system default still applies; an empty name was the
 * explicit "None" and becomes an empty list.
 */
export function migrateDeviceSelection(type: 'input' | 'output') {
	const namesKey = deviceNamesKey(type)
	if (readConfig<unknown>(namesKey, undefined) !== undefined) return
	const legacy = readConfig<string | null | undefined>(legacyDeviceNameKey(type), undefined)
	if (legacy === undefined) return
	writeConfig(namesKey, legacy === null ? null : legacy === '' ? [] : [legacy])
}

/** The saved names of one direction, migrating a single-device install on first read. */
export function readConfiguredDeviceNames(type: 'input' | 'output'): string[] | null {
	migrateDeviceSelection(type)
	return readConfig<string[] | null>(deviceNamesKey(type), null)
}

/** Persist a selection. The legacy single-name key stays in step for an older window. */
export function writeConfiguredDeviceNames(type: 'input' | 'output', names: string[] | null) {
	writeConfig(deviceNamesKey(type), names)
	writeConfig(legacyDeviceNameKey(type), names === null ? null : (names[0] ?? ''))
}

/**
 * Resolve one direction's configured devices from the config: the saved names and the hidden
 * list both live under `recording.*`. Every recording entry point (main window, dictation
 * hotkey, recording shortcut, meeting chrome) goes through here so they agree on what a pin means.
 */
export function resolveConfiguredSelection(devices: AudioDevice[], type: 'input' | 'output'): ConfiguredSelection {
	const savedNames = readConfiguredDeviceNames(type)
	const hiddenNames = readConfig<string[]>(type === 'input' ? CONFIG_KEYS.hiddenInputDevices : CONFIG_KEYS.hiddenOutputDevices, [])
	const forType = devices.filter((device) => (type === 'input') === device.isInput)
	const resolved = resolveSelections(forType, savedNames, hiddenNames)
	return {
		device: resolved.devices[0] ?? null,
		unavailableName: resolved.unavailableNames[0] ?? null,
		savedName: savedNames?.[0] ?? null,
		devices: resolved.devices,
		savedNames,
		unavailableNames: resolved.unavailableNames,
		hiddenNames,
	}
}

export interface DeviceMenuEntry {
	value: string
	label: string
	kind: 'none' | 'unavailable' | 'device' | 'hidden'
	device?: AudioDevice
	/** An output that exposes no monitor/loopback source: listed, but not selectable. */
	loopbackUnavailable?: boolean
}

/**
 * The picker's item list: "none", the unavailable pins (if any), the visible devices of
 * this direction, and a trailing hidden section. A hidden device reappears by selecting
 * its entry, which restores it.
 *
 * `hiddenNames` must already be direction-specific (callers keep separate input/output
 * lists): the direction of a hidden, absent device cannot be recovered here, so a shared
 * list would surface foreign-direction restore entries in this picker.
 */
export function deviceMenuEntries(
	devices: AudioDevice[],
	type: 'input' | 'output',
	hiddenNames: string[],
	unavailableNames: string | string[] | null,
): DeviceMenuEntry[] {
	const forType = devices.filter((device) => (type === 'input') === device.isInput)
	const visible = forType.filter((device) => !hiddenNames.includes(device.name))
	const unavailable = typeof unavailableNames === 'string' ? [unavailableNames] : (unavailableNames ?? [])
	const entries: DeviceMenuEntry[] = [{ value: 'none', label: '', kind: 'none' }]
	for (const name of unavailable) entries.push({ value: `unavailable:${name}`, label: name, kind: 'unavailable' })
	for (const device of visible) {
		entries.push({
			value: device.id,
			label: device.name,
			kind: 'device',
			device,
			loopbackUnavailable: type === 'output' && device.supportsLoopback === false,
		})
	}
	for (const name of hiddenNames) entries.push({ value: `hidden:${name}`, label: name, kind: 'hidden' })
	return entries
}

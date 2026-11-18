// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { m } from '~/paraglide/messages.js'
import type { AudioDevice } from '~/lib/audio'
import { CONFIG_KEYS } from '~/lib/config-keys'
import { RECORDING_START_FAILED_EVENT } from '~/components/meeting-browser-record-gate'
import BrowserWindow from './browser-window'

const mocks = vi.hoisted(() => ({
	invoke: vi.fn(),
	listen: vi.fn(),
	emit: vi.fn<(event: string, payload?: unknown) => Promise<void>>(async () => {}),
	listeners: new Map<string, (event: { payload: any }) => void>(),
	config: new Map<string, unknown>(),
	readConfig: vi.fn(),
	writeConfig: vi.fn(),
}))

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen, emit: mocks.emit }))
vi.mock('@tauri-apps/api/window', () => ({
	getCurrentWindow: () => ({ close: vi.fn(async () => {}), setTheme: vi.fn(async () => {}) }),
}))
vi.mock('~/lib/config-store', () => ({
	readConfig: mocks.readConfig,
	writeConfig: mocks.writeConfig,
	usePersisted: (key: string, initial: unknown) => [mocks.readConfig(key, initial), mocks.writeConfig],
}))

const session = {
	session: 7,
	url: 'https://meet.example.com/rooms/1',
	host: 'meet.example.com',
	canBack: true,
	canForward: false,
}

const devices: AudioDevice[] = [
	{ id: '0', name: 'Camera Mic', isInput: true, isDefault: true },
	{ id: '1', name: 'USB Mic', isInput: true, isDefault: false },
	{ id: '2', name: 'Speakers', isInput: false, isDefault: true },
	{ id: '3', name: 'Headphones', isInput: false, isDefault: false },
]

const recordingState = (payload: {
	recording: boolean
	startedAt: number | null
	sources?: ('microphone' | 'system')[]
	inputName?: string | null
	outputName?: string | null
}) => {
	act(() => mocks.listeners.get('meeting-browser-recording-state')?.({ payload }))
}

// Radix's select calls pointer-capture and scroll APIs jsdom does not implement.
beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false
	Element.prototype.releasePointerCapture ??= () => {}
	Element.prototype.setPointerCapture ??= () => {}
	Element.prototype.scrollIntoView ??= () => {}
})

beforeEach(() => {
	vi.resetAllMocks()
	mocks.listeners.clear()
	mocks.config.clear()
	mocks.config.set(CONFIG_KEYS.inputDeviceName, 'Camera Mic')
	mocks.config.set(CONFIG_KEYS.outputDeviceName, 'Speakers')
	mocks.invoke.mockImplementation(async (command: string) => {
		if (command === 'meeting_browser_session') return session
		if (command === 'meeting_browser_load') return { ...session, url: 'https://example.com/' }
		if (command === 'get_audio_devices') return devices
		if (command === 'get_browser_policy') return 'strict'
		if (command === 'browser_blocked_hosts') return []
		return undefined
	})
	mocks.listen.mockImplementation(async (event: string, callback: (event: { payload: any }) => void) => {
		mocks.listeners.set(event, callback)
		return () => mocks.listeners.delete(event)
	})
	mocks.readConfig.mockImplementation((key: string, fallback: unknown) => (mocks.config.has(key) ? mocks.config.get(key) : fallback))
	mocks.writeConfig.mockImplementation((key: string, value: unknown) => {
		mocks.config.set(key, value)
	})
})

afterEach(cleanup)

describe('browser chrome', () => {
	it('shows the session address and drives the page', async () => {
		render(<BrowserWindow session={7} />)
		const address = await screen.findByLabelText(m.meetingBarAddress())
		expect(address).toHaveProperty('value', session.url)

		await userEvent.click(screen.getByRole('button', { name: m.meetingBarReload() }))
		await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('meeting_browser_navigate', { session: 7, action: 'reload' }))

		await userEvent.clear(address)
		await userEvent.type(address, 'https://example.com/{Enter}')
		await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('meeting_browser_load', { session: 7, url: 'https://example.com/' }))
	})

	it('asks the main window to start a recording on a meeting host', async () => {
		render(<BrowserWindow session={7} />)
		const record = await screen.findByRole('button', { name: m.meetingBrowserRecord() })
		await userEvent.click(record)
		expect(mocks.emit).toHaveBeenCalledWith('meeting-browser-recording-toggle', { stop: false })
	})

	it('asks the main window for a recording that already runs', async () => {
		render(<BrowserWindow session={7} />)
		await screen.findByLabelText(m.meetingBarAddress())
		expect(mocks.emit).toHaveBeenCalledWith('meeting-browser-recording-state-request')
	})

	it('mirrors the recording state, timer and stop control', async () => {
		render(<BrowserWindow session={7} />)
		await screen.findByRole('combobox', { name: m.microphone() })

		recordingState({ recording: true, startedAt: Date.now() - 65_000 })

		const stop = await screen.findByRole('button', { name: m.meetingBrowserStop() })
		expect(screen.getByRole('timer').textContent).toBe('01:05')
		expect(screen.getByRole('meter', { name: `${m.microphone()} Camera Mic` })).toBeDefined()
		expect(screen.getByRole('meter', { name: `${m.systemAudio()} Speakers` })).toBeDefined()

		await userEvent.click(stop)
		expect(mocks.emit).toHaveBeenCalledWith('meeting-browser-recording-toggle', { stop: true })

		recordingState({ recording: false, startedAt: null })
		expect(await screen.findByRole('button', { name: m.meetingBrowserRecord() })).toBeDefined()
		expect(screen.queryByRole('timer')).toBeNull()
	})

	it('names the selected devices and disables the pickers while recording', async () => {
		render(<BrowserWindow session={7} />)
		const microphone = await screen.findByRole('combobox', { name: m.microphone() })
		const systemAudio = screen.getByRole('combobox', { name: m.systemAudio() })
		expect(microphone.textContent).toContain('Camera Mic')
		expect(systemAudio.textContent).toContain('Speakers')

		recordingState({ recording: true, startedAt: Date.now() })
		await waitFor(() => expect((screen.getByRole('combobox', { name: m.microphone() }) as HTMLButtonElement).disabled).toBe(true))
		expect((screen.getByRole('combobox', { name: m.systemAudio() }) as HTMLButtonElement).disabled).toBe(true)

		recordingState({ recording: false, startedAt: null })
		await waitFor(() => expect((screen.getByRole('combobox', { name: m.microphone() }) as HTMLButtonElement).disabled).toBe(false))
	})

	it('mirrors the devices the running recording actually uses', async () => {
		render(<BrowserWindow session={7} />)
		await screen.findByRole('combobox', { name: m.microphone() })

		// A run started elsewhere reports its devices: the microphone differs from the config and
		// the output is not captured at all.
		recordingState({ recording: true, startedAt: Date.now(), sources: ['microphone'], inputName: 'USB Mic', outputName: null })

		const microphone = screen.getByRole('combobox', { name: m.microphone() }) as HTMLSelectElement
		const systemAudio = screen.getByRole('combobox', { name: m.systemAudio() }) as HTMLSelectElement
		expect(microphone.disabled).toBe(true)
		expect(microphone.value).toBe('1')
		expect(microphone.selectedOptions[0].textContent).toBe('USB Mic')
		expect(systemAudio.disabled).toBe(true)
		expect(systemAudio.value).toBe('none')
		expect(systemAudio.selectedOptions[0].textContent).toBe(m.noRecord())
		expect(screen.getByRole('meter', { name: `${m.microphone()} USB Mic` })).toBeDefined()
		expect(screen.queryByRole('meter', { name: `${m.systemAudio()} Speakers` })).toBeNull()

		recordingState({ recording: false, startedAt: null })
		await waitFor(() => expect((screen.getByRole('combobox', { name: m.microphone() }) as HTMLSelectElement).value).toBe('0'))
	})

	it('persists a device picked in the chrome under the shared config key', async () => {
		render(<BrowserWindow session={7} />)
		const microphone = await screen.findByRole('combobox', { name: m.microphone() })

		// A native select: its options are drawn by the platform, not by a popup inside the chrome.
		// The whole device list is offered, so nothing is cut off at the toolbar's edge; the check
		// mark tells which devices are in the captured set.
		expect([...microphone.querySelectorAll('option')].map((option) => option.textContent)).toEqual([m.noRecord(), '✓ Camera Mic', 'USB Mic'])
		const systemAudio = screen.getByRole('combobox', { name: m.systemAudio() })
		expect([...systemAudio.querySelectorAll('option')].map((option) => option.textContent)).toEqual([m.noRecord(), '✓ Speakers', 'Headphones'])

		await userEvent.selectOptions(microphone, 'USB Mic')

		await waitFor(() =>
			expect(mocks.writeConfig).toHaveBeenCalledWith(CONFIG_KEYS.inputDeviceNames, ['Camera Mic', 'USB Mic']),
		)
		await waitFor(() => expect(mocks.writeConfig).toHaveBeenCalledWith(CONFIG_KEYS.inputDeviceName, 'Camera Mic'))
		await waitFor(() => expect(screen.getByRole('combobox', { name: m.microphone() }).textContent).toContain('USB Mic'))
	})

	it('offers to allow a host the allowlist refused', async () => {
		render(<BrowserWindow session={7} />)
		await screen.findByLabelText(m.meetingBarAddress())

		act(() => mocks.listeners.get('meeting-browser-navigation-blocked')?.({ payload: { session: 7, host: 'cdn.other.test' } }))
		expect(await screen.findByText(m.browserNavigationBlocked({ host: 'cdn.other.test' }))).toBeTruthy()

		await userEvent.click(screen.getByRole('button', { name: m.browserBlockedHostAllow() }))
		await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('browser_allow_host', { host: 'cdn.other.test' }))
		await waitFor(() => expect(screen.queryByText(m.browserNavigationBlocked({ host: 'cdn.other.test' }))).toBeNull())
	})

	it('closes the session from the chrome', async () => {
		render(<BrowserWindow session={7} />)
		await screen.findByLabelText(m.meetingBarAddress())
		await userEvent.click(screen.getByRole('button', { name: m.meetingBarClose() }))
		await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('meeting_browser_close', { session: 7 }))
	})

	it('asks the close gate instead of force-closing during a recording', async () => {
		mocks.invoke.mockImplementation(async (command: string) => {
			if (command === 'meeting_browser_session') return session
			if (command === 'get_audio_devices') return devices
			if (command === 'get_browser_policy') return 'strict'
			if (command === 'browser_blocked_hosts') return []
			if (command === 'recording_active') return true
			return undefined
		})
		render(<BrowserWindow session={7} />)
		await screen.findByLabelText(m.meetingBarAddress())

		await userEvent.click(screen.getByRole('button', { name: m.meetingBarClose() }))

		// The same question the native title-bar close asks; Rust's own close would leave the
		// recording running with no confirmation.
		await waitFor(() => expect(mocks.emit).toHaveBeenCalledWith('meeting-browser-close-requested', { session: 7 }))
		expect(mocks.invoke).not.toHaveBeenCalledWith('meeting_browser_close', expect.anything())
	})

	it('routes a meeting scheme link through the settings field handler', async () => {
		render(<BrowserWindow session={7} />)
		const address = await screen.findByLabelText(m.meetingBarAddress())

		await userEvent.clear(address)
		await userEvent.type(address, 'webex://meet.example.com/rooms/1{Enter}')

		// Not loadable by the page webview, so it takes the same mapped route as Settings.
		await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('open_meeting_link', { raw: 'webex://meet.example.com/rooms/1' }))
		expect(mocks.invoke).not.toHaveBeenCalledWith('meeting_browser_load', expect.anything())
	})

	it('shows a refused recording start in its own error line', async () => {
		render(<BrowserWindow session={7} />)
		await screen.findByLabelText(m.meetingBarAddress())

		act(() => mocks.listeners.get(RECORDING_START_FAILED_EVENT)?.({ payload: undefined }))

		// The error modal opened in the main window, which the person in the meeting cannot see.
		expect(await screen.findByText(m.meetingBrowserStartFailed())).toBeTruthy()
	})

	it('starts and stops a local video capture from the bar', async () => {
		mocks.invoke.mockImplementation(async (command: string) => {
			if (command === 'meeting_browser_session') return session
			if (command === 'get_audio_devices') return devices
			if (command === 'get_browser_policy') return 'strict'
			if (command === 'browser_blocked_hosts') return []
			if (command === 'recording_active') return true
			if (command === 'video_capture_status') return { supported: true, backend: 'x11grab', reason: null }
			if (command === 'video_recording_state') {
				return { session: 7, recording: false, startedAt: null, path: null, error: null }
			}
			if (command === 'start_video_recording') {
				return { session: 7, recording: true, startedAt: 1_700_000_000_000, path: '/projects/Video.mp4', error: null }
			}
			if (command === 'stop_video_recording') {
				return { session: 7, recording: false, startedAt: 1_700_000_000_000, path: '/projects/Video.mp4', error: null }
			}
			return undefined
		})
		render(<BrowserWindow session={7} />)
		// The meeting is already recording; the video joins that take.
		await screen.findByLabelText(m.meetingBarAddress())
		recordingState({ recording: true, startedAt: Date.now() })

		await userEvent.click(await screen.findByRole('button', { name: m.meetingBrowserRecordVideo() }))
		await waitFor(() =>
			expect(mocks.invoke).toHaveBeenCalledWith('start_video_recording', {
				session: 7,
				projectsPath: null,
				recordingName: null,
				options: { codec: 'libx264', crf: 28, bitrateKbps: 6000, resolution: 'source', frameRate: 30 },
			}),
		)

		const stop = await screen.findByRole('button', { name: m.meetingBrowserStopVideo() })
		await userEvent.click(stop)
		await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('stop_video_recording', { session: 7 }))
		expect(await screen.findByRole('button', { name: m.meetingBrowserRecordVideo() })).toBeDefined()
	})

	it('starts the meeting audio before the video and stops it with the video', async () => {
		let audioConfirmed = false
		mocks.emit.mockImplementation(async (event: string, payload?: unknown) => {
			// Stand in for the main window's record gate: a start request is confirmed with state.
			if (event === 'meeting-browser-recording-toggle' && (payload as { stop?: boolean } | undefined)?.stop === false) {
				audioConfirmed = true
				recordingState({ recording: true, startedAt: Date.now() })
			}
		})
		mocks.invoke.mockImplementation(async (command: string) => {
			if (command === 'meeting_browser_session') return session
			if (command === 'get_audio_devices') return devices
			if (command === 'get_browser_policy') return 'strict'
			if (command === 'browser_blocked_hosts') return []
			if (command === 'recording_active') return audioConfirmed
			if (command === 'video_capture_status') return { supported: true, backend: 'x11grab', reason: null }
			if (command === 'video_recording_state') return { session: 7, recording: false, startedAt: null, path: null, error: null }
			if (command === 'start_video_recording') {
				// The capture is only allowed once the recorder has confirmed the audio take.
				expect(audioConfirmed).toBe(true)
				return { session: 7, recording: true, startedAt: 1_700_000_000_000, path: '/projects/Video.mp4', error: null }
			}
			if (command === 'stop_video_recording') {
				return { session: 7, recording: false, startedAt: 1_700_000_000_000, path: '/projects/Video.mp4', error: null }
			}
			return undefined
		})
		render(<BrowserWindow session={7} />)
		await screen.findByLabelText(m.meetingBarAddress())

		await userEvent.click(await screen.findByRole('button', { name: m.meetingBrowserRecordVideo() }))
		await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('start_video_recording', expect.anything()))
		expect(mocks.emit).toHaveBeenCalledWith('meeting-browser-recording-toggle', { stop: false })
		// The audio button and the level indicator are on, because the recorder really runs.
		expect(await screen.findByRole('button', { name: m.meetingBrowserStop() })).toBeDefined()
		expect(screen.getByRole('timer')).toBeDefined()

		await userEvent.click(screen.getByRole('button', { name: m.meetingBrowserStopVideo() }))
		// The audio take existed only for this video, so stopping the video saves the meeting.
		await waitFor(() =>
			expect(mocks.emit).toHaveBeenCalledWith('meeting-browser-recording-toggle', { stop: true }),
		)
	})

	it('refuses the video when the meeting audio cannot start', async () => {
		mocks.emit.mockImplementation(async (event: string, payload?: unknown) => {
			if (event === 'meeting-browser-recording-toggle' && (payload as { stop?: boolean } | undefined)?.stop === false) {
				act(() => mocks.listeners.get(RECORDING_START_FAILED_EVENT)?.({ payload: undefined }))
			}
		})
		mocks.invoke.mockImplementation(async (command: string) => {
			if (command === 'meeting_browser_session') return session
			if (command === 'get_audio_devices') return devices
			if (command === 'get_browser_policy') return 'strict'
			if (command === 'browser_blocked_hosts') return []
			if (command === 'recording_active') return false
			return undefined
		})
		render(<BrowserWindow session={7} />)
		await screen.findByLabelText(m.meetingBarAddress())

		await userEvent.click(await screen.findByRole('button', { name: m.meetingBrowserRecordVideo() }))

		expect(await screen.findByText(m.meetingBrowserVideoNeedsAudio())).toBeTruthy()
		expect(mocks.invoke).not.toHaveBeenCalledWith('start_video_recording', expect.anything())
	})

	it('mirrors a video capture started or stopped elsewhere', async () => {
		render(<BrowserWindow session={7} />)
		await screen.findByLabelText(m.meetingBarAddress())

		act(() =>
			mocks.listeners.get('video-recording-state')?.({
				payload: { session: 7, recording: true, startedAt: Date.now(), path: '/projects/Video.mp4', error: null },
			}),
		)
		expect(await screen.findByRole('button', { name: m.meetingBrowserStopVideo() })).toBeDefined()

		act(() =>
			mocks.listeners.get('video-recording-state')?.({
				payload: { session: 7, recording: false, startedAt: null, path: '/projects/Video.mp4', error: null },
			}),
		)
		expect(await screen.findByRole('button', { name: m.meetingBrowserRecordVideo() })).toBeDefined()
	})

	it('disables video with the platform reason when no backend exists', async () => {
		mocks.invoke.mockImplementation(async (command: string) => {
			if (command === 'meeting_browser_session') return session
			if (command === 'get_audio_devices') return devices
			if (command === 'get_browser_policy') return 'strict'
			if (command === 'browser_blocked_hosts') return []
			if (command === 'video_capture_status') {
				return { supported: false, backend: null, reason: 'Wayland does not expose window capture.' }
			}
			return undefined
		})
		render(<BrowserWindow session={7} />)

		const button = await screen.findByRole('button', { name: m.meetingBrowserRecordVideo() })
		await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(true))
		expect(button.getAttribute('title')).toBe('Wayland does not expose window capture.')
	})
})

describe('blocked hosts in the chrome', () => {
	function withBlocked(hosts: string[], policy: 'strict' | 'trusted-site' = 'strict') {
		mocks.invoke.mockImplementation(async (command: string) => {
			if (command === 'meeting_browser_session') return session
			if (command === 'get_audio_devices') return devices
			if (command === 'get_browser_policy') return policy
			if (command === 'browser_blocked_hosts') return hosts
			if (command === 'browser_allow_host') return []
			return undefined
		})
	}

	it('grows the chrome for the blocked list and allows a host without leaving the browser', async () => {
		withBlocked(['cdn.other.test'])
		render(<BrowserWindow session={7} />)

		const trigger = await screen.findByRole('button', { name: m.browserBlockedHostsCount({ count: 1 }) })
		// The region is not a popover: it does not exist until the chrome has been grown for it.
		expect(screen.queryByText('cdn.other.test')).toBeNull()
		await userEvent.click(trigger)
		expect(await screen.findByRole('region', { name: m.browserBlockedHosts() })).toBeTruthy()
		expect(await screen.findByText('cdn.other.test')).toBeTruthy()
		await waitFor(() =>
			expect(mocks.invoke).toHaveBeenCalledWith('browser_set_chrome_expanded', { session: 7, expanded: true }),
		)

		await userEvent.click(screen.getByRole('button', { name: m.browserBlockedHostAllowHost({ host: 'cdn.other.test' }) }))
		await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('browser_allow_host', { host: 'cdn.other.test' }))
		await waitFor(() => expect(screen.queryByText('cdn.other.test')).toBeNull())
		// Allow folds the chrome back, so the page takes the space again.
		await waitFor(() =>
			expect(mocks.invoke).toHaveBeenCalledWith('browser_set_chrome_expanded', { session: 7, expanded: false }),
		)
	})

	it('folds the list back when the shield is pressed a second time', async () => {
		withBlocked(['cdn.other.test'])
		render(<BrowserWindow session={7} />)

		const trigger = await screen.findByRole('button', { name: m.browserBlockedHostsCount({ count: 1 }) })
		await userEvent.click(trigger)
		expect(await screen.findByText('cdn.other.test')).toBeTruthy()

		await userEvent.click(trigger)
		await waitFor(() => expect(screen.queryByText('cdn.other.test')).toBeNull())
		await waitFor(() =>
			expect(mocks.invoke).toHaveBeenCalledWith('browser_set_chrome_expanded', { session: 7, expanded: false }),
		)
	})

	it('hides the blocked control while the policy is trusted-site', async () => {
		withBlocked(['cdn.other.test'], 'trusted-site')
		render(<BrowserWindow session={7} />)
		await screen.findByLabelText(m.meetingBarAddress())
		expect(screen.queryByRole('button', { name: m.browserBlockedHostsCount({ count: 1 }) })).toBeNull()
	})

	it('hides an open list when the policy changes to trusted-site', async () => {
		withBlocked(['cdn.other.test'])
		render(<BrowserWindow session={7} />)

		await userEvent.click(await screen.findByRole('button', { name: m.browserBlockedHostsCount({ count: 1 }) }))
		expect(await screen.findByText('cdn.other.test')).toBeTruthy()

		act(() => mocks.listeners.get('browser-policy')?.({ payload: 'trusted-site' }))

		await waitFor(() => expect(screen.queryByText('cdn.other.test')).toBeNull())
		expect(screen.queryByRole('button', { name: m.browserBlockedHostsCount({ count: 1 }) })).toBeNull()
		await waitFor(() =>
			expect(mocks.invoke).toHaveBeenCalledWith('browser_set_chrome_expanded', { session: 7, expanded: false }),
		)
	})

	it('hides the blocked control when nothing was blocked', async () => {
		withBlocked([])
		render(<BrowserWindow session={7} />)
		await screen.findByLabelText(m.meetingBarAddress())
		expect(screen.queryByRole('region', { name: m.browserBlockedHosts() })).toBeNull()
	})
})

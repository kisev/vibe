// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '~/components/ui/tooltip'
import { CONFIG_KEYS } from '~/lib/config-keys'
import { m } from '~/paraglide/messages.js'
import { VideoRecordingSettings } from './video'

const mocks = vi.hoisted(() => ({
	invoke: vi.fn(),
	config: new Map<string, unknown>(),
	writeConfig: vi.fn(),
}))

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('~/lib/config-store', () => ({
	usePersisted: (key: string, initial: unknown) => {
		const value = mocks.config.has(key) ? mocks.config.get(key) : initial
		const setValue = (next: unknown) => {
			mocks.config.set(key, next)
			mocks.writeConfig(key, next)
		}
		return [value, setValue]
	},
}))

const encoders = [
	{ id: 'libx264', available: true },
	{ id: 'h264_nvenc', available: true },
	{ id: 'h264_qsv', available: false },
	{ id: 'h264_amf', available: false },
]

beforeEach(() => {
	mocks.invoke.mockReset()
	mocks.writeConfig.mockClear()
	mocks.config.clear()
	mocks.invoke.mockImplementation(async (command: string) => (command === 'video_encoder_options' ? encoders : undefined))
})

afterEach(cleanup)

function renderSettings() {
	render(
		<TooltipProvider>
			<VideoRecordingSettings />
		</TooltipProvider>,
	)
}

describe('meeting video settings', () => {
	it('offers only the encoders this machine can run and persists a pick', async () => {
		const user = userEvent.setup()
		renderSettings()

		const codec = (await screen.findByLabelText(m.videoCodec())) as HTMLSelectElement
		await waitFor(() => expect([...codec.options].map((option) => option.value)).toEqual(['libx264', 'h264_nvenc']))

		await user.selectOptions(codec, 'h264_nvenc')
		expect(mocks.writeConfig).toHaveBeenCalledWith(CONFIG_KEYS.videoCodec, 'h264_nvenc')
	})

	it('defaults to software CRF 28, source size and 30 fps', () => {
		renderSettings()

		expect(screen.getByLabelText(m.videoCrf())).toHaveProperty('value', '28')
		expect(screen.getByLabelText(m.videoResolution())).toHaveProperty('value', 'source')
		expect(screen.getByLabelText(m.videoFrameRate())).toHaveProperty('value', '30')
		expect(screen.getByText(m.videoContainerNote())).toBeTruthy()
	})

	it('switches quality to a bitrate for a hardware encoder and persists the mode values', async () => {
		mocks.config.set(CONFIG_KEYS.videoCodec, 'h264_nvenc')
		const user = userEvent.setup()
		renderSettings()

		expect(await screen.findByLabelText(m.videoBitrate())).toHaveProperty('value', '6000')
		expect(screen.queryByLabelText(m.videoCrf())).toBeNull()

		await user.selectOptions(screen.getByLabelText(m.videoResolution()), '720p')
		expect(mocks.writeConfig).toHaveBeenCalledWith(CONFIG_KEYS.videoResolution, '720p')

		await user.selectOptions(screen.getByLabelText(m.videoFrameRate()), '60')
		expect(mocks.writeConfig).toHaveBeenCalledWith(CONFIG_KEYS.videoFrameRate, 60)
	})
})

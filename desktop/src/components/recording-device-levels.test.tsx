// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { m } from '~/paraglide/messages.js'
import { RecordingDeviceLevels } from './recording-device-levels'

vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => undefined) }))

afterEach(cleanup)

describe('the recording screen device set', () => {
	it('shows one meter per selected device before the recording starts', () => {
		render(<RecordingDeviceLevels active={false} names={['USB Mic', 'Room Mic', 'Line Out']} />)
		expect(screen.getByRole('meter', { name: 'USB Mic' })).toBeTruthy()
		expect(screen.getByRole('meter', { name: 'Room Mic' })).toBeTruthy()
		expect(screen.getByRole('meter', { name: 'Line Out' })).toBeTruthy()
	})

	it('labels each device with the side it captures', () => {
		render(
			<RecordingDeviceLevels
				active={false}
				devices={[
					{ name: 'USB Mic', role: 'microphone' },
					{ name: 'Line Out', role: 'system' },
				]}
			/>,
		)
		expect(screen.getByText(m.microphone())).toBeTruthy()
		expect(screen.getByText(m.systemAudio())).toBeTruthy()
		expect(screen.getAllByRole('meter')).toHaveLength(2)
	})

	it('renders nothing for an empty selection', () => {
		const { container } = render(<RecordingDeviceLevels active={false} names={[]} />)
		expect(container.firstChild).toBeNull()
	})
})

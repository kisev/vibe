// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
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

	it('renders nothing for an empty selection', () => {
		const { container } = render(<RecordingDeviceLevels active={false} names={[]} />)
		expect(container.firstChild).toBeNull()
	})
})

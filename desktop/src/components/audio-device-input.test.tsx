// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AudioDevice } from '~/lib/audio'
import AudioDeviceInput from './audio-device-input'

// The picker is a popover of checkable rows; its selection semantics are what matter at the DOM
// level, while the trigger must always say what the set is (names, count, or an absent pin).
afterEach(cleanup)

// jsdom lacks the APIs Radix's popover/trigger touch.
beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false
	Element.prototype.releasePointerCapture ??= () => {}
	Element.prototype.setPointerCapture ??= () => {}
	Element.prototype.scrollIntoView ??= () => {}
})

const devices: AudioDevice[] = [
	{ id: '0', name: 'Camera Mic', isInput: true, isDefault: true },
	{ id: '1', name: 'Bluetooth', isInput: true, isDefault: false },
]

describe('AudioDeviceInput trigger', () => {
	it('shows the selected device name', () => {
		render(<AudioDeviceInput type="input" devices={devices} selected={[devices[0]]} onChange={vi.fn()} />)
		expect(screen.getByRole('combobox').textContent).toContain('Camera Mic')
	})

	it('names how many devices are selected', () => {
		render(<AudioDeviceInput type="input" devices={devices} selected={devices} onChange={vi.fn()} />)
		expect(screen.getByRole('combobox').textContent).toContain('2 devices')
	})

	it('flags a missing pinned device instead of falling back to none', () => {
		render(<AudioDeviceInput type="input" devices={devices} selected={[]} unavailableNames={['Bluetooth']} onChange={vi.fn()} />)
		const trigger = screen.getByRole('combobox').textContent ?? ''
		expect(trigger).toContain('Bluetooth')
		expect(trigger).toContain('unavailable')
	})

	it('shows none when nothing is selected', () => {
		render(<AudioDeviceInput type="input" devices={devices} selected={[]} onChange={vi.fn()} />)
		expect(screen.getByRole('combobox').textContent).not.toContain('Camera Mic')
	})
})

describe('AudioDeviceInput multi-select', () => {
	it('adds a device to the set instead of replacing the first', async () => {
		const onChange = vi.fn()
		const user = userEvent.setup()
		render(<AudioDeviceInput type="input" devices={devices} selected={[devices[0]]} onChange={onChange} />)
		await user.click(screen.getByRole('combobox'))
		await user.click(await screen.findByRole('checkbox', { name: 'Bluetooth' }))
		expect(onChange).toHaveBeenCalledWith([devices[0], devices[1]])
	})

	it('removes a device that is already in the set', async () => {
		const onChange = vi.fn()
		const user = userEvent.setup()
		render(<AudioDeviceInput type="input" devices={devices} selected={devices} onChange={onChange} />)
		await user.click(screen.getByRole('combobox'))
		await user.click(await screen.findByRole('checkbox', { name: 'Camera Mic' }))
		expect(onChange).toHaveBeenCalledWith([devices[1]])
	})

	it('clears the set with None', async () => {
		const onChange = vi.fn()
		const user = userEvent.setup()
		render(<AudioDeviceInput type="input" devices={devices} selected={devices} onChange={onChange} />)
		await user.click(screen.getByRole('combobox'))
		await user.click(await screen.findByRole('option'))
		expect(onChange).toHaveBeenCalledWith([])
	})

	it('refuses an output that exposes no loopback', async () => {
		const onChange = vi.fn()
		const user = userEvent.setup()
		const outputs: AudioDevice[] = [{ id: '9', name: 'Line Out', isInput: false, isDefault: true, supportsLoopback: false }]
		render(<AudioDeviceInput type="output" devices={outputs} selected={[]} onChange={onChange} />)
		await user.click(screen.getByRole('combobox'))
		const row = await screen.findByRole('checkbox', { name: /Line Out/ })
		expect((row as HTMLButtonElement).disabled).toBe(true)
		await user.click(row)
		expect(onChange).not.toHaveBeenCalled()
	})
})

describe('AudioDeviceInput hide interaction', () => {
	it('hides the device from the eye button without selecting it', async () => {
		const onHide = vi.fn()
		const onChange = vi.fn()
		const user = userEvent.setup()
		render(<AudioDeviceInput type="input" devices={devices} selected={[devices[0]]} onChange={onChange} onHide={onHide} hiddenNames={[]} />)
		await user.click(screen.getByRole('combobox'))
		const eye = await screen.findByLabelText('Hide Bluetooth')
		await user.click(eye)
		expect(onHide).toHaveBeenCalledWith(devices[1])
		expect(onChange).not.toHaveBeenCalledWith([devices[0], devices[1]])
	})
})

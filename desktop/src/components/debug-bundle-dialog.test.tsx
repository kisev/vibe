// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { m } from '~/paraglide/messages.js'
import { DebugBundleDialog } from './debug-bundle-dialog'

afterEach(cleanup)

const contents = ['info.txt — versions and catalog digest', 'log.txt — the current log']

function renderDialog(overrides: Partial<React.ComponentProps<typeof DebugBundleDialog>> = {}) {
	const handlers = { onClose: vi.fn(), onCreate: vi.fn() }
	render(
		<DebugBundleDialog contents={contents} creating={false} {...handlers} {...overrides} />,
	)
	return handlers
}

describe('debug bundle dialog', () => {
	it('lists the archive contents before anything is written', () => {
		renderDialog()
		expect(screen.getByText(m.debugBundle())).toBeTruthy()
		for (const line of contents) expect(screen.getByText(line)).toBeTruthy()
	})

	it('creates the archive only on confirmation', async () => {
		const { onCreate, onClose } = renderDialog()
		expect(onCreate).not.toHaveBeenCalled()
		await userEvent.click(screen.getByRole('button', { name: m.debugBundleCreate() }))
		expect(onCreate).toHaveBeenCalled()
		expect(onClose).not.toHaveBeenCalled()
	})

	it('renders nothing without contents', () => {
		renderDialog({ contents: null })
		expect(screen.queryByText(m.debugBundle())).toBeNull()
	})
})

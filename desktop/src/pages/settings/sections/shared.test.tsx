// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { TooltipProvider } from '~/components/ui/tooltip'
import { m } from '~/paraglide/messages.js'
import { ActionRow, SettingsRow } from './shared'

afterEach(cleanup)

function renderRow(hint?: string, description?: string) {
	return render(
		<TooltipProvider delayDuration={0}>
			<SettingsRow label="Sample parameter" hint={hint} description={description}>
				<span>control</span>
			</SettingsRow>
		</TooltipProvider>,
	)
}

describe('settings row help', () => {
	it('shows the short hint visibly and the longer explanation behind the info icon', async () => {
		const user = userEvent.setup()
		renderRow(m.infoTheme(), m.themeExplanation())

		// The hint is the visible one-liner under the label, not the tooltip.
		expect(screen.getByText(m.infoTheme()).tagName).toBe('P')
		expect(screen.queryByText(m.themeExplanation())).toBeNull()

		const info = screen.getByRole('button', { name: m.parameterHelp() })
		await user.hover(info)

		const tooltip = await screen.findByRole('tooltip')
		expect(tooltip.textContent).toBe(m.themeExplanation())
	})

	it('renders no info icon when the row has no longer explanation', () => {
		renderRow(m.infoTheme())
		expect(screen.queryByRole('button', { name: m.parameterHelp() })).toBeNull()
		// The hint itself stays visible.
		expect(screen.getByText(m.infoTheme())).toBeTruthy()
	})

	it('renders the longer explanation in the chosen locale', async () => {
		const { setLocale } = await import('~/paraglide/runtime.js')
		await setLocale('ru-RU')
		try {
			const user = userEvent.setup()
			renderRow(m.focusWindowOnFinish(), m.focusWindowOnFinishExplanation())

			const info = screen.getByRole('button', { name: m.parameterHelp() })
			await user.hover(info)

			const tooltip = await screen.findByRole('tooltip')
			// The tooltip carries the localized explanation — the English text would mean the
			// locale never reached the settings surfaces.
			expect(tooltip.textContent).toBe(m.focusWindowOnFinishExplanation())
			expect(tooltip.textContent).not.toContain('Brings the Vibe window to the front')
		} finally {
			await setLocale('en-US')
		}
	})

	it('keeps the hint visible on an action row without nesting a help button', () => {
		render(
			<TooltipProvider>
				<ActionRow label="Reset app" hint={m.infoTheme()} description={m.themeExplanation()} onClick={() => {}} />
			</TooltipProvider>,
		)

		// The row itself is the only control: a help button nested inside it would be invalid
		// markup and its clicks would run the row action instead of showing the hint. The
		// longer explanation stays visible instead, so nothing is only reachable by hover.
		expect(screen.getAllByRole('button')).toHaveLength(1)
		expect(screen.queryByRole('button', { name: m.parameterHelp() })).toBeNull()
		expect(screen.getByText(m.infoTheme())).toBeTruthy()
		expect(screen.getByText(m.themeExplanation())).toBeTruthy()
	})
})

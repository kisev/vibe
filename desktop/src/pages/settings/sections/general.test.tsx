// @vitest-environment jsdom
//
// The upstream credit is pure rendering over the config constants: these tests
// pin the wording and the two links, so a future edit cannot silently drop the
// fork's thanks or point it at the wrong address.
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '~/components/ui/tooltip'
import { m } from '~/paraglide/messages.js'
import * as config from '~/lib/config'
import { GeneralSection } from './general'
import type { SettingsViewModel } from './shared'

vi.mock('@tauri-apps/plugin-opener', () => ({
	openUrl: vi.fn(async () => {}),
}))

vi.mock('@tauri-apps/plugin-autostart', () => ({
	isEnabled: async () => false,
	enable: async () => {},
	disable: async () => {},
}))

vi.mock('./updater-controls', () => ({ UpdateControls: () => null }))
vi.mock('~/components/debug-bundle-dialog', () => ({ DebugBundleDialog: () => null }))
vi.mock('~/components/report-preview', () => ({ ReportPreview: () => null }))
vi.mock('~/components/display-language-input', () => ({
	DisplayLanguageInput: () => null,
}))

const noop = () => {}

const vm = {
	preference: {
		displayLanguage: 'en-US',
		setDisplayLanguage: noop,
		theme: 'light',
		setTheme: noop,
		closeToTray: false,
		setCloseToTray: noop,
		preventSleep: false,
		setPreventSleep: noop,
	},
	reportIssue: noop,
	showBundleContents: noop,
	issueReport: null,
	closeIssueReport: noop,
	bundleContents: null,
	creatingBundle: false,
	closeBundle: noop,
} as unknown as SettingsViewModel

afterEach(() => {
	cleanup()
	vi.mocked(openUrl).mockClear()
})

const { openUrl } = await import('@tauri-apps/plugin-opener')

describe('GeneralSection upstream credit', () => {
	it("states the fork's basis and thanks the original author", () => {
		render(
			<TooltipProvider>
				<GeneralSection vm={vm} />
			</TooltipProvider>,
		)

		// getByText throws when the credit is missing, so its success is the assertion.
		expect(
			screen.getByText(m.creditUpstream({ project: 'Vibe', author: '@thewh1teagle' })),
		).toBeTruthy()
	})

	it('links the original project and its author', async () => {
		const user = userEvent.setup()
		render(
			<TooltipProvider>
				<GeneralSection vm={vm} />
			</TooltipProvider>,
		)

		await user.click(screen.getByRole('button', { name: 'Vibe' }))
		expect(openUrl).toHaveBeenCalledWith(config.upstreamURL)

		await user.click(screen.getByRole('button', { name: '@thewh1teagle' }))
		expect(openUrl).toHaveBeenCalledWith(config.upstreamAuthorURL)
	})
})

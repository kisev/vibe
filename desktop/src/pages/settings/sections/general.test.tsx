// @vitest-environment jsdom
//
// The upstream credit is pure rendering over the config constants: these tests
// pin the wording and the two links, so a future edit cannot silently drop the
// fork's thanks or point it at the wrong address.
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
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
		expect(screen.getByText(m.creditUpstream({ project: 'Vibe', author: '@thewh1teagle' }))).toBeTruthy()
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

describe('donation entry point', () => {
	it("opens the upstream project's support page from Settings → General", async () => {
		const user = userEvent.setup()
		render(
			<TooltipProvider>
				<GeneralSection vm={vm} />
			</TooltipProvider>,
		)

		await user.click(screen.getByRole('button', { name: m.supportTheProject() }))
		expect(openUrl).toHaveBeenCalledWith(config.supportVibeURL)
	})

	it('keeps the support URL pointed at the upstream project', () => {
		// The fork owes the original author the credit: this URL must never drift to a fork page.
		expect(config.supportVibeURL.startsWith('https://thewh1teagle.github.io/vibe/')).toBe(true)
	})
})

describe('row hint and explanation split', () => {
	it('keeps the short hint visible and the longer explanation behind the info icon', async () => {
		const user = userEvent.setup()
		render(
			<TooltipProvider>
				<GeneralSection vm={vm} />
			</TooltipProvider>,
		)

		// The hint is the visible one-liner; the longer explanation never renders as body text.
		expect(screen.getByText(m.infoDisplayLanguage())).toBeTruthy()
		expect(screen.queryByText(m.displayLanguageExplanation())).toBeNull()

		// The first parameter row in General is the display language.
		const info = screen.getAllByRole('button', { name: m.parameterHelp() })[0]!
		await user.hover(info)
		const tooltip = await screen.findByRole('tooltip')
		expect(tooltip.textContent).toBe(m.displayLanguageExplanation())
	})
})

describe('no upstream community link', () => {
	it('renders no Discord entry in Settings → General', () => {
		render(
			<TooltipProvider>
				<GeneralSection vm={vm} />
			</TooltipProvider>,
		)

		expect(screen.queryByText(/discord/i)).toBeNull()
		expect(screen.queryByRole('button', { name: /discord/i })).toBeNull()
	})

	/** Every file under `root`, skipping tests, as absolute paths. */
	function listSourceFiles(root: string): string[] {
		return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
			const path = join(root, entry.name)
			if (entry.isDirectory()) return listSourceFiles(path)
			if (entry.name.includes('.test.')) return []
			return /\.(tsx?|json|svg|css|md)$/.test(entry.name) ? [path] : []
		})
	}

	/** Walks up from this test to the directory that owns `i18n/` and `desktop/`. */
	function repoRoot(): string {
		for (let dir = __dirname; dirname(dir) !== dir; dir = dirname(dir)) {
			if (existsSync(join(dir, 'i18n', 'desktop')) && existsSync(join(dir, 'desktop', 'src'))) return dir
		}
		throw new Error('could not locate the repository root')
	}

	it('keeps no Discord URL or string in the app sources or message catalogs', () => {
		// The spec names the codebase, not just this page: the link, its URL and its catalog
		// strings were removed together, and none of them may return unnoticed.
		const root = repoRoot()
		const sources = listSourceFiles(join(root, 'desktop', 'src'))
		const catalogs = listSourceFiles(join(root, 'i18n', 'desktop'))
		for (const path of [...sources, ...catalogs]) {
			expect(path, 'no Discord file may return to the tree').not.toMatch(/discord/i)
			expect(readFileSync(path, 'utf8'), `${path} mentions Discord`).not.toMatch(/discord/i)
		}
	})
})

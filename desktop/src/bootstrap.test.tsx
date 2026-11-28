// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { waitFor } from '@testing-library/react'
import { CONFIG_KEYS } from './lib/config-keys'

const mocks = vi.hoisted(() => ({
	windowLabel: 'main',
	loadConfigStore: vi.fn(),
	runMigrations: vi.fn(),
	unregisterAll: vi.fn(),
	render: vi.fn(),
	readConfig: vi.fn(),
	setLocale: vi.fn(),
	// What getLocale answers; setLocale implementations move it, as the real runtime would.
	locale: 'en-US' as string,
}))

vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: mocks.windowLabel }) }))
vi.mock('@tauri-apps/plugin-global-shortcut', () => ({ unregisterAll: mocks.unregisterAll }))
vi.mock('./lib/config-store', () => ({
	loadConfigStore: mocks.loadConfigStore,
	readConfig: mocks.readConfig,
}))
// First paint applies the configured locale and theme, so bootstrap reads these at module level.
vi.mock('./paraglide/runtime.js', () => ({
	setLocale: mocks.setLocale,
	getLocale: () => mocks.locale,
	getTextDirection: () => 'ltr',
	isLocale: (locale: string) => locale === 'en-US' || locale === 'ru-RU',
}))
vi.mock('./lib/migrations', () => ({ runMigrations: mocks.runMigrations }))
vi.mock('./root', () => ({ default: () => null }))
vi.mock('react-dom/client', () => ({ default: { createRoot: () => ({ render: mocks.render }) } }))

beforeEach(() => {
	vi.resetModules()
	vi.resetAllMocks()
	mocks.windowLabel = 'main'
	mocks.locale = 'en-US'
	document.body.innerHTML = '<div id="root"></div>'
})

afterEach(() => vi.restoreAllMocks())

/** A dynamic import plus the start chain can take seconds under a loaded suite; the default 5 s
 * times out and leaves a pending start that then calls the next test's mocks. */
const BOOT_TIMEOUT = 30_000

describe('shortcut recovery after a webview reload', () => {
	it(
		'finishes clearing stale native shortcuts before either provider can register again',
		async () => {
			let finishCleanup!: () => void
			mocks.unregisterAll.mockImplementation(() => new Promise<void>((resolve) => (finishCleanup = resolve)))
			await import('./bootstrap')
			await waitFor(() => expect(mocks.unregisterAll).toHaveBeenCalledOnce(), { timeout: BOOT_TIMEOUT })
			expect(mocks.render).not.toHaveBeenCalled()
			finishCleanup()
			await waitFor(() => expect(mocks.render).toHaveBeenCalledOnce(), { timeout: BOOT_TIMEOUT })
		},
		BOOT_TIMEOUT,
	)

	it.each(['dictation-indicator', 'meeting-prompt'])(
		'does not release live shortcuts when %s opens',
		async (label) => {
			mocks.windowLabel = label
			await import('./bootstrap')
			await waitFor(() => expect(mocks.render).toHaveBeenCalledOnce(), { timeout: BOOT_TIMEOUT })
			expect(mocks.unregisterAll).not.toHaveBeenCalled()
		},
		BOOT_TIMEOUT,
	)

	it(
		'keeps Settings accessible if native cleanup fails',
		async () => {
			const error = new Error('Native cleanup failed')
			const log = vi.spyOn(console, 'error').mockImplementation(() => {})
			mocks.unregisterAll.mockRejectedValue(error)
			await import('./bootstrap')
			await waitFor(() => expect(mocks.render).toHaveBeenCalledOnce(), { timeout: BOOT_TIMEOUT })
			expect(log).toHaveBeenCalledWith('Failed to clear shortcuts from the previous webview:', error)
		},
		BOOT_TIMEOUT,
	)

	it('grants the native cleanup command used during startup', () => {
		const capabilities = JSON.parse(readFileSync(join(__dirname, '../src-tauri/capabilities/main.json'), 'utf8'))
		expect(capabilities.permissions).toContain('global-shortcut:allow-unregister-all')
	})
})

describe('first paint applies the saved appearance', () => {
	it(
		'sets the stored locale and theme before React renders the first frame',
		async () => {
			// A stored preference for the Russian locale and the dark palette.
			mocks.readConfig.mockImplementation((key: string, fallback: unknown) => {
				if (key === CONFIG_KEYS.displayLanguage) return 'ru-RU'
				if (key === CONFIG_KEYS.theme) return 'dark'
				return fallback
			})
			// The mocked runtime answers getLocale with the last locale setLocale accepted.
			mocks.setLocale.mockImplementation((locale: string) => {
				mocks.locale = locale
			})
			if (typeof window.matchMedia !== 'function') {
				window.matchMedia = ((query: string) => ({ matches: query.includes('dark') })) as unknown as typeof window.matchMedia
			}
			// Snapshot the document exactly at the moment the first frame renders.
			let painted: { lang: string; dark: boolean; dir: string } | null = null
			mocks.render.mockImplementation(() => {
				painted = {
					lang: document.documentElement.lang,
					dark: document.documentElement.classList.contains('dark'),
					dir: document.body.dir,
				}
			})

			await import('./bootstrap')
			await waitFor(() => expect(mocks.render).toHaveBeenCalledOnce(), { timeout: BOOT_TIMEOUT })

			expect(mocks.setLocale).toHaveBeenCalledWith('ru-RU', { reload: false })
			// The locale is applied before the first paint, not corrected after it.
			expect(mocks.setLocale.mock.invocationCallOrder[0]).toBeLessThan(mocks.render.mock.invocationCallOrder[0]!)
			expect(painted).toEqual({ lang: 'ru-RU', dark: true, dir: 'ltr' })
		},
		BOOT_TIMEOUT,
	)
})

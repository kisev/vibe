// @vitest-environment jsdom
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import App from './App'
import { productionBase } from './lib/siteBase'
import { developmentLinks } from './lib/site'
import { m } from './paraglide/messages.js'

// Node's disabled `localStorage` global shadows jsdom's in this environment, so give the
// tests a real in-memory Storage; the runtime treats it exactly like the browser's.
const memory = new Map<string, string>()
const memoryStorage = {
	get length() {
		return memory.size
	},
	clear: () => memory.clear(),
	getItem: (key: string) => memory.get(key) ?? null,
	key: (index: number) => [...memory.keys()][index] ?? null,
	removeItem: (key: string) => void memory.delete(key),
	setItem: (key: string, value: string) => void memory.set(key, String(value)),
} as unknown as Storage
Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage, configurable: true, writable: true })

function featuresLink() {
	return screen.getAllByRole('link', { name: m.features() })[0]
}

beforeEach(() => {
	cleanup()
	localStorage.clear()
	window.history.replaceState({}, '', '/vibe/')
})

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
})

describe('the shipped site', () => {
	it('serves path routes under /vibe', () => {
		render(createElement(App))

		expect(featuresLink().getAttribute('href')).toBe('/vibe/features')
	})

	it('serves the Development page with links into the dev branch', () => {
		window.history.replaceState({}, '', '/vibe/development')
		render(createElement(App))

		expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(m.development())
		for (const link of developmentLinks) {
			expect(document.querySelector(`a[href="${link.href}"]`), link.key).not.toBeNull()
		}
		expect(developmentLinks.filter((link) => link.href.startsWith('https://github.com/kisev/vibe/'))).toHaveLength(3)
		expect(developmentLinks.find((link) => link.key === 'manifest')?.href).toBe(`${productionBase}updater/dev.json`)
	})
})

describe('upstream support surfaces', () => {
	const DONATION = /kofi|ko-fi|donat|patreon|buymeacoffee|opencollective|liberapay/i
	const pages = ['/vibe/', '/vibe/features', '/vibe/roadmap', '/vibe/docs', '/vibe/changelog', '/vibe/development']

	// Scenario: browsing the site. No page links to, embeds or renders a donation
	// surface, and the removed supporters wall does not come back.
	it('shows no donation surface on any page', () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })),
		)

		for (const path of pages) {
			window.history.replaceState({}, '', path)
			const view = render(createElement(App))

			const targets = [...document.querySelectorAll('a[href], iframe[src]')].map(
				(element) => element.getAttribute('href') ?? element.getAttribute('src') ?? '',
			)
			expect(targets.filter((target) => DONATION.test(target)), path).toEqual([])
			expect(screen.queryByText(/loved by thousands|support vibe|supporters/i), path).toBeNull()

			view.unmount()
		}
	})

	// Scenario: reading the privacy policy. The footer control opens the PDF the site serves.
	it('opens the privacy policy PDF', async () => {
		window.history.replaceState({}, '', '/vibe/')
		render(createElement(App))

		fireEvent.click(screen.getByRole('button', { name: m['privacy-policy']() }))
		const frame = await screen.findByTitle(m['privacy-policy']())
		expect(frame.getAttribute('src')).toBe(`${productionBase}privacy_policy.pdf`)
	})
})

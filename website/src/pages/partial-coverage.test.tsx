// @vitest-environment jsdom

// The rendered half of the partial-coverage fallback model: a locale whose
// translation of one docs page and one changelog entry is missing renders those
// entries in English WHOLE, while the page chrome (headings, category and
// section labels) stays in the chosen locale. This is the scenario the
// website-i18n spec names: "the English page renders whole, with the rest of the
// chrome in the chosen locale".
import { cleanup, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import Layout from '~/components/Layout'
import Changelog from '~/pages/Changelog'
import Docs from '~/pages/Docs'

// Node's disabled `localStorage` shadows jsdom's here; paraglide reads it on first render.
const memory = new Map<string, string>()
Object.defineProperty(globalThis, 'localStorage', {
	configurable: true,
	writable: true,
	value: {
		get length() {
			return memory.size
		},
		clear: () => memory.clear(),
		getItem: (key: string) => memory.get(key) ?? null,
		key: (index: number) => [...memory.keys()][index] ?? null,
		removeItem: (key: string) => void memory.delete(key),
		setItem: (key: string, value: string) => memory.set(key, String(value)),
	} as unknown as Storage,
})

// French with one docs page and one changelog entry made unreadable: the state a
// half-written translation leaves behind, and the state the loaders treat like a
// missing one.
vi.mock('../../../i18n/docs/fr-FR/reference/cli.md?raw', () => {
	throw new Error('fixture: the cli translation is missing')
})
vi.mock('../../../i18n/changelog/fr-FR/1.0.0.md?raw', () => {
	throw new Error('fixture: the 1.0.0 translation is missing')
})

// Only the unmocked fixture sources: the mocked files cannot be read here.
const englishCli = import.meta.glob('../../../i18n/docs/en-US/reference/cli.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const frenchInstall = import.meta.glob('../../../i18n/docs/fr-FR/tutorials/install.md', { query: '?raw', import: 'default', eager: true }) as Record<
	string,
	string
>
const englishReleases = import.meta.glob('../../../i18n/changelog/1.0.0.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const frenchReleases = import.meta.glob('../../../i18n/changelog/fr-FR/1.1.0.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>

function rawFile(files: Record<string, string>, suffix: string) {
	const found = Object.entries(files).find(([path]) => path.endsWith(suffix))
	if (!found) throw new Error(`test fixture missing: ${suffix}`)
	return found[1]
}

function h1(markdown: string) {
	return /^#\s+(.+?)\s*$/m.exec(markdown)?.[1] ?? ''
}

function frontmatterTitle(markdown: string) {
	return /^title:\s*"(.+)"$/m.exec(markdown)?.[1] ?? ''
}

function renderSite(path: string) {
	window.history.replaceState({}, '', path)
	return render(
		createElement(
			BrowserRouter,
			{ basename: '/vibe' },
			createElement(
				Routes,
				null,
				createElement(
					Route,
					{ element: createElement(Layout) },
					createElement(Route, { path: 'docs', element: createElement(Docs) }),
					createElement(Route, { path: 'changelog', element: createElement(Changelog) }),
					createElement(Route, { path: 'changelog/:version', element: createElement(Changelog) }),
				),
			),
		),
	)
}

afterEach(cleanup)

describe('a partially covered locale renders docs', () => {
	it('shows the untranslated page in English whole with the chrome in the chosen locale', async () => {
		renderSite('/vibe/docs?lang=fr-FR#cli')

		// The untranslated page renders the English article whole; waiting for it
		// also lets the rest of the page settle, so the chrome can be read after.
		await screen.findByRole('heading', { name: h1(rawFile(englishCli, '/en-US/reference/cli.md')) })
		expect(screen.getByText(/forwards the arguments to the bundled/)).toBeTruthy()
		// The chrome is French: the page heading and the category label.
		expect(screen.getByRole('heading', { name: 'Documentation de Vibe' })).toBeTruthy()
		expect(screen.getByText('Référence')).toBeTruthy()
		// The article is not the French translation, which never loaded.
		expect(screen.queryByText('Ligne de commande')).toBeNull()
		// And the fallback is per page, not for the whole locale: the pages French
		// has translated keep their French titles in the same navigation.
		expect(screen.getByRole('button', { name: h1(rawFile(frenchInstall, '/fr-FR/tutorials/install.md')) })).toBeTruthy()
	})
})

describe('a partially covered locale renders the changelog', () => {
	it('shows the untranslated entry in English whole with the chrome in the chosen locale', async () => {
		renderSite('/vibe/changelog?lang=fr-FR')

		// The untranslated entry renders the English release whole: its title…
		const english = rawFile(englishReleases, '/i18n/changelog/1.0.0.md')
		await screen.findByRole('heading', { name: frontmatterTitle(english) })
		// …and its date, formatted in the entry's own locale, not the chosen one.
		expect(screen.getByText('November 9, 2026')).toBeTruthy()
		expect(screen.queryByText(/Un seul moteur, un seul catalogue/)).toBeNull()
		// The chrome is French: the page heading and the section badges, one per entry.
		expect(screen.getByRole('heading', { name: 'Journal des modifications' })).toBeTruthy()
		expect(screen.getAllByText('Nouveautés').length).toBeGreaterThan(0)
		// And the fallback is per entry, not for the whole locale: the release
		// French has translated keeps its French title and date.
		const french = rawFile(frenchReleases, '/fr-FR/1.1.0.md')
		expect(screen.getByRole('heading', { name: frontmatterTitle(french) })).toBeTruthy()
		expect(screen.getByText('16 novembre 2026')).toBeTruthy()
	})
})

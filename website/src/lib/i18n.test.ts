// @vitest-environment jsdom
import { createElement, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import { parse } from '@babel/parser'
import * as t from '@babel/types'
import { getLocale, locales } from '../paraglide/runtime.js'
import Layout from '../components/Layout'
import Changelog from '../pages/Changelog'
import Docs from '../pages/Docs'
import Features from '../pages/Features'
import Roadmap from '../pages/Roadmap'
import { localeFromSearch, safeTranslate, supportedWebsiteLocales, urlWithLocale, writeLocaleToUrl } from './i18n'

// Test files live beside the pages they exercise; their fixtures are not user-visible copy.
const pageSources = import.meta.glob(['../pages/*.tsx', '!../pages/*.test.tsx'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const componentSources = import.meta.glob(['../components/*.tsx', '!../components/*.test.tsx'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const changelogTranslations = import.meta.glob('../../../i18n/changelog/*/*.md') as Record<string, unknown>
const englishChangelog = import.meta.glob('../../../i18n/changelog/*.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const translatedChangelog = import.meta.glob('../../../i18n/changelog/*/*.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const docsPages = import.meta.glob('../../../i18n/docs/*/**/*.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const roadmapTranslations = import.meta.glob('../../../i18n/roadmap/*.json', { eager: true, import: 'default' }) as Record<
	string,
	Record<string, { title: string; why: string }>
>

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

/** Names that are the same in every language: brands, platforms and people. */
const BRAND_NAMES = new Set([
	'Vibe',
	'GitHub',
	'macOS',
	'Windows',
	'Linux',
	'macOS / Windows / Linux',
	'Apple',
	'Intel',
	'NVIDIA',
	'AMD',
])

/** Attributes whose value a visitor can read or hear. */
const VISIBLE_ATTRIBUTES = new Set(['aria-label', 'aria-description', 'aria-roledescription', 'title', 'alt', 'placeholder', 'text', 'label', 'hint'])

/** Object keys whose string values are rendered without going through a message. */
const VISIBLE_PROPERTIES = new Set(['title', 'description', 'label', 'text', 'hint', 'time', 'name', 'message'])

/**
 * Prose the guard would fail on. Identifiers, file names, paths and brand names
 * are allowed; anything with a space (or a capitalised word) must be a message.
 */
function isVisibleProse(raw: string): boolean {
	const value = raw.replace(/\s+/g, ' ').trim()
	if (!/[A-Za-z]{2,}/.test(value)) return false
	if (BRAND_NAMES.has(value)) return false
	if (!/\s/.test(value) && /^[\w./:@+-]+$/.test(value)) {
		// `podcast-episode.mp3` and `Documents/Vibe` are identifiers, `Save` is prose.
		return !/^[a-z0-9]/.test(value) && !/[./:_-]/.test(value)
	}
	return true
}

function scanSource(path: string, source: string, violations: string[]) {
	// The guard predates TypeScript 7, whose native compiler dropped the in-memory
	// AST this scan was written against; @babel/parser parses the same TSX with a
	// stable API. One structural difference matters here: Babel folds TS's
	// `NoSubstitutionTemplateLiteral` and `TemplateExpression` into a single
	// `TemplateLiteral` node, told apart by whether it has any expressions.
	const file = parse(source, { sourceType: 'module', plugins: ['typescript', 'jsx'] })

	function report(node: t.Node, text: string) {
		if (!isVisibleProse(text)) return
		const line = node.loc?.start.line ?? 1
		violations.push(`${path}:${line}: "${text.replace(/\s+/g, ' ').trim()}"`)
	}

	function checkExpression(expression: t.Node | null | undefined) {
		if (!expression) return
		if (t.isStringLiteral(expression)) {
			report(expression, expression.value)
		} else if (t.isTemplateLiteral(expression)) {
			// Both the head and every span literal are user-visible on their own.
			for (const quasi of expression.quasis) report(quasi, quasi.value.cooked ?? quasi.value.raw)
		} else if (t.isConditionalExpression(expression)) {
			checkExpression(expression.consequent)
			checkExpression(expression.alternate)
		} else if (t.isBinaryExpression(expression) && expression.operator === '+') {
			checkExpression(expression.left)
			checkExpression(expression.right)
		}
	}

	function jsxAttributeName(node: t.JSXAttribute): string | null {
		return t.isJSXIdentifier(node.name) ? node.name.name : null
	}

	function objectPropertyName(node: t.ObjectProperty): string | null {
		if (t.isIdentifier(node.key)) return node.key.name
		if (t.isStringLiteral(node.key)) return node.key.value
		return null
	}

	function visit(node: t.Node, parent: t.Node | undefined) {
		if (t.isJSXText(node)) {
			report(node, node.value)
		} else if (t.isJSXAttribute(node)) {
			const name = jsxAttributeName(node)
			if (name && VISIBLE_ATTRIBUTES.has(name) && node.value) {
				if (t.isStringLiteral(node.value)) report(node.value, node.value.value)
				else if (t.isJSXExpressionContainer(node.value)) checkExpression(node.value.expression)
			}
		} else if (t.isJSXExpressionContainer(node) && parent && (t.isJSXElement(parent) || t.isJSXFragment(parent))) {
			// A literal rendered directly as a child: {condition ? 'Buy now' : 'Sold out'}.
			checkExpression(node.expression)
		} else if (t.isObjectProperty(node)) {
			const name = objectPropertyName(node)
			if (name && VISIBLE_PROPERTIES.has(name) && t.isStringLiteral(node.value)) {
				report(node.value, node.value.value)
			} else if (name && VISIBLE_PROPERTIES.has(name) && t.isTemplateLiteral(node.value) && node.value.expressions.length === 0) {
				const [quasi] = node.value.quasis
				if (quasi) report(node.value, quasi.value.cooked ?? quasi.value.raw)
			}
		}
		for (const child of children(node)) visit(child, node)
	}

	function children(node: t.Node): t.Node[] {
		const found: t.Node[] = []
		for (const value of Object.values(node)) {
			if (Array.isArray(value)) {
				for (const item of value) if (t.isNode(item)) found.push(item)
			} else if (t.isNode(value)) {
				found.push(value)
			}
		}
		return found
	}

	visit(file.program, undefined)
}

/** A raw source picked out of an `import.meta.glob` map by a path suffix. */
function rawFile(files: Record<string, string>, suffix: string) {
	const found = Object.entries(files).find(([path]) => path.endsWith(suffix))
	if (!found) throw new Error(`test fixture missing: ${suffix}`)
	return found[1]
}

/** The bold lead of a changelog bullet — its title, and the part every locale translates. */
function boldLead(markdown: string) {
	return /\*\*(.+?)\*\*/.exec(markdown)?.[1] ?? ''
}

function h1(markdown: string) {
	return /^#\s+(.+?)\s*$/m.exec(markdown)?.[1] ?? ''
}

function switchTo(locale: string) {
	fireEvent.click(screen.getAllByRole('button', { name: 'Language' })[0])
	const option = document.querySelector(`[data-locale="${locale}"]`)
	expect(option).not.toBeNull()
	fireEvent.click(option as HTMLElement)
}

/** The real app's route table, so a test can land on /docs, /roadmap or /changelog/dev. */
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
					createElement(Route, { index: true, element: createElement('div') }),
					createElement(Route, { path: 'features', element: createElement(Features) }),
					createElement(Route, { path: 'roadmap', element: createElement(Roadmap) }),
					createElement(Route, { path: 'docs', element: createElement(Docs) }),
					createElement(Route, { path: 'changelog/:version', element: createElement(Changelog) }),
				),
			),
		),
	)
}

function respondWith(body: unknown) {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => ({ ok: true, status: 200, json: async () => body })),
	)
}

function renderLayout(url: string, page: ReactElement = createElement('div')) {
	window.history.replaceState({}, '', url)
	return render(
		createElement(
			BrowserRouter,
			{ basename: '/vibe' },
			createElement(
				Routes,
				null,
				createElement(Route, { element: createElement(Layout) }, createElement(Route, { index: true, element: page }), createElement(Route, { path: 'features', element: createElement('div') })),
			),
		),
	)
}

beforeEach(() => {
	cleanup()
	localStorage.clear()
	window.history.replaceState({}, '', '/vibe/')
	document.documentElement.removeAttribute('lang')
	document.documentElement.removeAttribute('dir')
	document.body.removeAttribute('dir')
})

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
})

describe('website i18n', () => {
	it('derives website locales from the central registry', () => {
		expect(supportedWebsiteLocales).toContain('en-US')
		expect(supportedWebsiteLocales).toContain('he-IL')
	})

	it('falls back safely when a message is missing', () => {
		expect(safeTranslate({}, 'missing', 'Fallback')).toBe('Fallback')
	})

	it('offers exactly the website locales, matching the changelog translation set', () => {
		expect([...supportedWebsiteLocales].sort()).toEqual([...locales].sort())
		const changelogLocales = [...new Set(Object.keys(changelogTranslations).map((path) => path.split('/').at(-2)))]
		expect(changelogLocales.sort()).toEqual(supportedWebsiteLocales.filter((code) => code !== 'en-US').sort())
	})
})

describe('locale URL parameter', () => {
	it('reads only supported locales from the search string', () => {
		expect(localeFromSearch('?lang=he-IL')).toBe('he-IL')
		expect(localeFromSearch('?lang=xx-YY')).toBeUndefined()
		expect(localeFromSearch('')).toBeUndefined()
	})

	it('writes lang while preserving other parameters and the hash', () => {
		expect(urlWithLocale('/vibe/features?foo=1&lang=fr-FR#install', 'he-IL')).toBe('/vibe/features?foo=1&lang=he-IL#install')
	})

	it('replaces the current history entry instead of adding one', () => {
		window.history.replaceState({ marker: true }, '', '/vibe/docs?tab=models#windows')
		const length = window.history.length
		writeLocaleToUrl('ru-RU')
		expect(window.location.pathname).toBe('/vibe/docs')
		expect(window.location.search).toBe('?tab=models&lang=ru-RU')
		expect(window.location.hash).toBe('#windows')
		expect(window.history.length).toBe(length)
	})
})

describe('layout document attributes', () => {
	it('adopts a supported ?lang= over the stored choice and makes it the stored choice', () => {
		localStorage.setItem('PARAGLIDE_LOCALE', 'ru-RU')
		renderLayout('/vibe/?lang=he-IL&ref=share')
		expect(getLocale()).toBe('he-IL')
		expect(localStorage.getItem('PARAGLIDE_LOCALE')).toBe('he-IL')
		expect(document.documentElement.lang).toBe('he-IL')
		expect(document.documentElement.getAttribute('dir')).toBe('rtl')
		expect(document.body.getAttribute('dir')).toBe('rtl')
	})

	it('keeps the stored choice when the URL has no lang parameter', () => {
		localStorage.setItem('PARAGLIDE_LOCALE', 'ru-RU')
		renderLayout('/vibe/')
		expect(getLocale()).toBe('ru-RU')
		expect(document.documentElement.lang).toBe('ru-RU')
		expect(document.documentElement.getAttribute('dir')).toBe('ltr')
		// The choice is represented in the URL so a link from here carries it.
		expect(new URLSearchParams(window.location.search).get('lang')).toBe('ru-RU')
	})

	it('renders the selector in both layouts and lists exactly the website locales', () => {
		renderLayout('/vibe/')
		const placements = [...document.querySelectorAll('[data-placement]')].map((element) => element.getAttribute('data-placement'))
		expect(placements).toEqual(['mobile', 'desktop'])

		fireEvent.click(screen.getAllByRole('button', { name: 'Language' })[0])
		const listed = [...document.querySelectorAll('[data-locale]')].map((element) => element.getAttribute('data-locale'))
		expect(listed).toEqual([...supportedWebsiteLocales])

		// Each option is named in its own language, marked with that language for screen
		// readers, and the current one is marked pressed.
		const russian = document.querySelector('[data-locale="ru-RU"]')
		expect(russian?.textContent).toContain('русский')
		expect(russian?.querySelector('span')?.getAttribute('lang')).toBe('ru-RU')
		const active = document.querySelector('[data-locale="en-US"]')
		expect(active?.getAttribute('aria-pressed')).toBe('true')
		expect(active?.querySelector('svg')).not.toBeNull()
		expect(document.querySelector('[data-locale="ru-RU"]')?.getAttribute('aria-pressed')).toBe('false')
	})

	it('switches locale, direction, lang and URL together', () => {
		renderLayout('/vibe/?foo=1#docs')
		fireEvent.click(screen.getAllByRole('button', { name: 'Language' })[0])
		const option = document.querySelector('[data-locale="he-IL"]')
		expect(option).not.toBeNull()
		fireEvent.click(option as HTMLElement)

		expect(getLocale()).toBe('he-IL')
		expect(document.documentElement.lang).toBe('he-IL')
		expect(document.documentElement.getAttribute('dir')).toBe('rtl')
		expect(window.location.search).toBe('?foo=1&lang=he-IL')
		expect(window.location.hash).toBe('#docs')
	})

	it('re-renders the page body, not just the header, when the locale changes', () => {
		renderLayout('/vibe/', createElement(Features))
		expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Features')

		fireEvent.click(screen.getAllByRole('button', { name: 'Language' })[0])
		fireEvent.click(document.querySelector('[data-locale="fr-FR"]') as HTMLElement)

		expect(getLocale()).toBe('fr-FR')
		expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Caractéristiques')
		expect(screen.queryByRole('heading', { level: 1, name: 'Features' })).toBeNull()
	})

	it('reloads changelog entries that were cached in state for the previous locale', async () => {
		renderLayout('/vibe/', createElement(Changelog))
		expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Changelog')

		fireEvent.click(screen.getAllByRole('button', { name: 'Language' })[0])
		fireEvent.click(document.querySelector('[data-locale="fr-FR"]') as HTMLElement)

		expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Journal des modifications')
		// The release list is fetched per locale once the page knows which locale it is in.
		await waitFor(() => expect(screen.getByText(/Un seul moteur, un seul catalogue de modèles/)).toBeTruthy())
	})

	it('keeps the choice in the URL across in-site navigation', async () => {
		localStorage.setItem('PARAGLIDE_LOCALE', 'fr-FR')
		renderLayout('/vibe/')
		const featuresLink = screen.getAllByRole('link').find((link) => link.getAttribute('href')?.endsWith('/features'))
		expect(featuresLink).not.toBeNull()
		fireEvent.click(featuresLink as HTMLElement)
		await waitFor(() => expect(window.location.pathname).toBe('/vibe/features'))
		expect(getLocale()).toBe('fr-FR')
		expect(new URLSearchParams(window.location.search).get('lang')).toBe('fr-FR')
	})
})

describe('translated surfaces after a locale switch', () => {
	it('shows a release changelog in the chosen locale without its English entry', async () => {
		// The dev alias is covered by the route tests; this uses a released entry so the
		// assertion holds while the unreleased one is empty between releases.
		const englishTitle = boldLead(rawFile(englishChangelog, '/i18n/changelog/1.0.0.md'))
		const frenchTitle = boldLead(rawFile(translatedChangelog, '/fr-FR/1.0.0.md'))

		// Opened from a shared link: after switching away from the link's language,
		// the page must follow the switch rather than the locale captured on load.
		renderSite('/vibe/changelog/1.0.0?lang=en-US')
		await waitFor(() => expect(document.body.textContent).toContain(englishTitle))

		switchTo('fr-FR')

		await waitFor(() => expect(document.body.textContent).toContain(frenchTitle))
		expect(document.body.textContent).not.toContain(englishTitle)
	})

	it('shows roadmap cards in the chosen locale and keeps English only for an untranslated change', async () => {
		const french = Object.entries(roadmapTranslations).find(([path]) => path.endsWith('/fr-FR.json'))?.[1]
		expect(french).toBeDefined()
		const translatedName = Object.keys(french as Record<string, unknown>)[0]
		const card = (french as Record<string, { title: string; why: string }>)[translatedName]
		respondWith([
			{ name: translatedName, title: 'English card title', why: 'English card summary' },
			{ name: 'not-yet-translated', title: 'Untranslated card', why: 'Stays in English' },
		])

		renderSite('/vibe/roadmap')
		expect(await screen.findByText('English card title')).toBeTruthy()

		switchTo('fr-FR')

		await waitFor(() => expect(screen.getByText(card.title)).toBeTruthy())
		expect(screen.getByText(card.why)).toBeTruthy()
		expect(screen.queryByText('English card title')).toBeNull()
		// Per-entry fallback: one translated card never blanks the rest of the list.
		expect(screen.getByText('Untranslated card')).toBeTruthy()
	})

	it('waits for the docs translation instead of leaving the English page behind', async () => {
		const englishTitle = h1(rawFile(docsPages, '/en-US/tutorials/install.md'))
		const frenchTitle = h1(rawFile(docsPages, '/fr-FR/tutorials/install.md'))

		renderSite('/vibe/docs')
		await waitFor(() => expect(document.body.textContent).toContain(englishTitle))

		switchTo('fr-FR')

		await waitFor(() => expect(document.body.textContent).toContain(frenchTitle))
		expect(document.body.textContent).not.toContain(englishTitle)
	})
})

describe('string coverage guard', () => {
	it('finds no hardcoded visible English in page and component sources', () => {
		const violations: string[] = []
		for (const [path, source] of Object.entries({ ...pageSources, ...componentSources })) {
			scanSource(path, source, violations)
		}
		expect(violations).toEqual([])
	})

	it('catches a planted literal', () => {
		const violations: string[] = []
		scanSource('Plant.tsx', 'export default function Plant() {\n\treturn <h1>Buy now</h1>\n}\n', violations)
		expect(violations).toHaveLength(1)
		expect(violations[0]).toContain('Buy now')
	})
})

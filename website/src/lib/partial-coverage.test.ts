// The fallback model on a locale with partial coverage, pinned at the data layer:
// docs pages and changelog entries fall back to English WHOLE (never paragraph by
// paragraph or bullet by bullet), while the chrome resolves per KEY through the
// Paraglide message functions the site compiles from i18n/website/<locale>.json.
//
// Every real website locale currently translates every page, release and key, so
// the partial state is a fixture: the two translations below are made unreadable,
// which is the state the loaders document as "a half-written translation" and
// treat exactly like a missing one, and the chrome half is compiled from a
// fixture catalog with the same Paraglide version the site builds with.
import { afterAll, describe, expect, it, vi } from 'vitest'
import { compileCatalog } from '@inlang/paraglide-js'
import { docs, loadDocs } from './docs'
import { hasTranslations, loadReleases, releases } from './changelog'

// French keeps its real translations for every page and release but the two made
// unreadable here, so the loaders see a locale that is partially covered.
vi.mock('../../../i18n/docs/fr-FR/reference/cli.md?raw', () => {
	throw new Error('fixture: the cli translation is missing')
})
vi.mock('../../../i18n/changelog/fr-FR/1.0.0.md?raw', () => {
	throw new Error('fixture: the 1.0.0 translation is missing')
})

describe('docs whole-page fallback', () => {
	it('renders the English page whole for a page the locale has not translated', async () => {
		const pages = await loadDocs('fr-FR')
		const cli = pages.find((page) => page.slug === 'cli')
		const english = docs.find((page) => page.slug === 'cli')
		expect(cli?.locale).toBe('en-US')
		// Whole, not merged: the fallback is the English page byte for byte.
		expect(cli?.title).toBe(english?.title)
		expect(cli?.markdown).toBe(english?.markdown)
	})

	it('keeps the pages the locale has translated', async () => {
		const pages = await loadDocs('fr-FR')
		const install = pages.find((page) => page.slug === 'install')
		const english = docs.find((page) => page.slug === 'install')
		expect(install?.locale).toBe('fr-FR')
		expect(install?.markdown).not.toBe(english?.markdown)
	})
})

describe('changelog whole-entry fallback', () => {
	it('renders the English release whole for an entry the locale has not translated', async () => {
		const list = await loadReleases('fr-FR')
		const old = list.find((release) => release.version === '1.0.0')
		const english = releases.find((release) => release.version === '1.0.0')
		expect(old?.locale).toBe('en-US')
		// Whole, not merged: the English title, date and every bullet, unchanged.
		expect(old).toEqual(english)
	})

	it('keeps the releases the locale has translated and still waits for them', async () => {
		const list = await loadReleases('fr-FR')
		expect(list.find((release) => release.version === '1.1.0')?.locale).toBe('fr-FR')
		// The page decides whether to wait on this, so a partially covered locale
		// must not look like an untranslated one.
		expect(hasTranslations('fr-FR')).toBe(true)
	})

	it('paints the English list for a locale with no translations at all', async () => {
		const none = await loadReleases('xx-XX')
		expect(none.map((release) => release.locale)).toEqual(releases.map(() => 'en-US'))
		expect(hasTranslations('xx-XX')).toBe(false)
	})
})

// A fixture catalog in the site's format: base locale, one partially covered
// locale, one key it translated and one it did not. Compiled with the Paraglide
// the site itself compiles through, so the per-key fallback below is the one the
// chrome would show.
const fixtureDir = 'node_modules/.tmp/paraglide-partial-coverage'
const plainText = (value: string) => [{ type: 'text' as const, value }]
const message = (id: string, translated: Array<[string, string]>) => ({
	id,
	declarations: [],
	messages: translated.map(([locale, value]) => {
		const messageId = `${id}_${locale}`
		return {
			bundle_id: id,
			id: messageId,
			locale,
			selectors: [],
			variants: [{ id: `${messageId}_0`, message_id: messageId, matches: [], pattern: plainText(value) }],
		}
	}),
})

/**
 * Node's fs, reached through a variable specifier: this browser-only package has
 * no `@types/node`, and a non-literal import skips the module resolution while
 * the cast keeps the three calls the fixture needs typed.
 */
type MinimalFs = {
	mkdirSync: (path: string, options: { recursive: true }) => void
	writeFileSync: (path: string, data: string) => void
	rmSync: (path: string, options: { recursive: boolean; force?: boolean }) => void
}
const fsModule = 'node:fs' as string
let cleanupFixture: (() => void) | undefined

afterAll(() => {
	cleanupFixture?.()
})

describe('chrome per-key fallback', () => {
	it('resolves a missing key from the base locale while translated keys stay in the locale', async () => {
		const output = await compileCatalog({
			catalog: {
				settings: { baseLocale: 'en-US', locales: ['en-US', 'xx-YY'] },
				bundles: [
					message('changelog', [
						['en-US', 'Changelog'],
						['xx-YY', 'Fixture changelog'],
					]),
					message('footerMadeWith', [['en-US', 'Made with care']]),
				],
			},
		})

		const fs = (await import(/* @vite-ignore */ fsModule)) as unknown as MinimalFs
		for (const [name, code] of Object.entries(output)) {
			const path = `${fixtureDir}/${name}`
			fs.mkdirSync(path.split('/').slice(0, -1).join('/'), { recursive: true })
			fs.writeFileSync(path, code)
		}
		cleanupFixture = () => fs.rmSync(fixtureDir, { recursive: true, force: true })
		const spec = `../../../${fixtureDir}/messages/_index.js`
		const m = (await import(/* @vite-ignore */ spec)) as Record<string, (inputs?: unknown, options?: { locale?: string }) => string>

		// The key xx-YY translated resolves to its own text…
		expect(m.changelog({}, { locale: 'xx-YY' })).toBe('Fixture changelog')
		// …the key it lacks falls back per key, not by falling back the whole locale.
		expect(m.footerMadeWith({}, { locale: 'xx-YY' })).toBe('Made with care')
		// The base locale resolves both, as the default and on request.
		expect(m.changelog()).toBe('Changelog')
		expect(m.footerMadeWith({}, { locale: 'en-US' })).toBe('Made with care')
	})
})

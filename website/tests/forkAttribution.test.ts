import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The site is the fork's, not upstream's. Every address it publishes — canonical, structured
 * data, sitemap, robots, the machine-readable summary, installer and repository links — must name
 * the fork, or a visitor and a crawler end up on someone else's project.
 */
const ROOT = new URL('..', import.meta.url).pathname
/** Upstream by any route a link can take: its own hosts, or its repository paths on GitHub. */
const UPSTREAM = /thewh1teagle\.(?:github\.io|com)|github\.com\/thewh1teagle/

/** Build output and generated copies: `public/docs` mirrors the repository docs, which discuss
 *  upstream on purpose, and `roadmap.json` is generated from change proposals that name it. */
const SKIP = new Set(['docs', 'roadmap.json', 'og.png'])

/** The deliberate credits: the footer's brief credit links upstream from `src/lib/site.ts`,
 *  the one constant per surface the attribution design keeps. */
const DELIBERATE = new Set(['src/lib/site.ts'])

function files(dir: string): string[] {
	return readdirSync(dir).flatMap((entry) => {
		if (SKIP.has(entry)) return []
		const path = join(dir, entry)
		if (statSync(path).isDirectory()) return files(path)
		return /\.(html|json|jsonld|txt|xml|sh|ts|tsx)$/.test(entry) ? [path] : []
	})
}

describe('the site names the fork', () => {
	it('publishes no upstream address anywhere a visitor or crawler reads it', () => {
		const offenders = ['src', 'public', 'index.html']
			.flatMap((entry) => (entry === 'index.html' ? [join(ROOT, entry)] : files(join(ROOT, entry))))
			.filter((path) => !path.includes('.test.'))
			.filter((path) => UPSTREAM.test(readFileSync(path, 'utf8')))
			.filter((path) => !DELIBERATE.has(path.replace(ROOT, '')))
			.map((path) => path.replace(ROOT, ''))

		expect(offenders).toEqual([])
	})

	it('keeps upstream in the two credit constants and nowhere else in their file', () => {
		const upstreamLines = readFileSync(join(ROOT, 'src/lib/site.ts'), 'utf8')
			.split('\n')
			.filter((line) => UPSTREAM.test(line))

		expect(upstreamLines).toEqual([
			"export const upstreamRepoURL = 'https://github.com/thewh1teagle/vibe'",
			"export const upstreamAuthorURL = 'https://github.com/thewh1teagle'",
		])
	})
})

describe('the site publishes one fork identity', () => {
	const SITE = 'https://kisev.github.io/vibe/'

	it('names the same fork address in the canonical URL, og:url and structured data', () => {
		const index = readFileSync(join(ROOT, 'index.html'), 'utf8')
		const structured = JSON.parse(readFileSync(join(ROOT, 'public/structured-data.jsonld'), 'utf8')) as {
			'@graph': Array<{ '@type': string; url?: string }>
		}

		expect(index).toContain(`<link rel="canonical" href="${SITE}"`)
		expect(index).toContain(`<meta property="og:url" content="${SITE}"`)
		expect(structured['@graph'].find((node) => node['@type'] === 'WebSite')?.url).toBe(SITE)
	})
})

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * `scripts/acknowledgments.py` writes `public/acknowledgments.json` from the
 * repository's lockfiles and the model catalogs, and the acknowledgments page
 * serves that generated file. These tests re-derive the exact set from the
 * same inputs — the parsing rules mirror the script's, and the two must move
 * together — so a dependency or model the generated file has not caught up
 * with fails the suite instead of shipping a stale credit.
 */
const SITE = fileURLToPath(new URL('..', import.meta.url))
const ROOT = join(SITE, '..')
const data = JSON.parse(readFileSync(join(SITE, 'public/acknowledgments.json'), 'utf8')) as {
	cargo: Array<{ name: string; version: string; license: string; url: string }>
	npm: Array<{ name: string; version: string; license: string; url: string }>
	python: Array<{ name: string; version: string; license: string; url: string }>
	models: Array<{ id: string; name: string; license: string; url: string }>
}

const CARGO_LOCKS = ['Cargo.lock', 'server/Cargo.lock', 'handoff/probe/Cargo.lock', 'handoff/wasm/Cargo.lock']
const PNPM_LOCKS = ['desktop/pnpm-lock.yaml', 'website/pnpm-lock.yaml', 'handoff/pwa/pnpm-lock.yaml']
const CATALOGS = ['desktop/src/data/handy-catalog.json', 'desktop/src/data/catalog-vibe.json']

function read(path: string): string {
	return readFileSync(join(ROOT, path), 'utf8')
}

/** One `[[...]]` block's body, stopping at the next section header. */
function tomlBlocks(text: string, header: string): string[] {
	return text
		.split(`[[${header}]]`)
		.slice(1)
		.map((chunk) => {
			const end = chunk.indexOf('\n[')
			return end < 0 ? chunk : chunk.slice(0, end)
		})
}

/** "name@version" for every locked crate that is not the repository's own workspace member. */
function cargoPairs(): Set<string> {
	const pairs = new Set<string>()
	for (const lock of CARGO_LOCKS) {
		for (const block of tomlBlocks(read(lock), 'package')) {
			const name = /^name = "(.+)"$/m.exec(block)?.[1]
			const version = /^version = "(.+)"$/m.exec(block)?.[1]
			// A package without a source is a path dependency: this repository, not a credit.
			if (name && version && /^source = /m.test(block)) pairs.add(`${name}@${version}`)
		}
	}
	return pairs
}

/** "name@version" for every package the pnpm locks install, minus the package manager's own. */
function pnpmPairs(): Set<string> {
	const pairs = new Set<string>()
	for (const lock of PNPM_LOCKS) {
		// A pnpm lock holds two YAML documents: the package manager's first, the project's second.
		for (const document of read(lock).split('\n---\n')) {
			const section = /^packages:\s*$/m.exec(document)
			if (!section) continue
			for (const line of document.slice((section.index ?? 0) + section[0].length).split('\n')) {
				if (line && !line.startsWith(' ')) break // the next top-level section
				const key = /^  (?:'([^']+)'|([^:\s']+)):\s*$/.exec(line)
				const name = key?.[1] ?? key?.[2]
				if (!name || name.startsWith('@pnpm/') || name.startsWith('pnpm@') || name === 'pnpm') continue
				const identity = name.split('(')[0]
				pairs.add(identity)
			}
		}
	}
	return pairs
}

/** "name@version" for the registry-sourced packages of the repository's uv project. */
function uvPairs(): Set<string> {
	const pairs = new Set<string>()
	for (const block of tomlBlocks(read('uv.lock'), 'package')) {
		const name = /^name = "(.+)"$/m.exec(block)?.[1]
		const version = /^version = "(.+)"$/m.exec(block)?.[1]
		if (name && version && /^source = \{ registry = /m.test(block)) pairs.add(`${name}@${version}`)
	}
	return pairs
}

/** The merged catalog's model ids, merged the way `desktop/src/lib/catalog.ts` merges. */
function modelIds(): string[] {
	const [handy, vibe] = CATALOGS.map((path) => JSON.parse(read(path)) as { models: Array<Record<string, unknown>> })

	function fileIdentity(model: Record<string, unknown>, file: { filename: string }): string {
		return `${model.repository}@${model.revision}/${file.filename}`
	}

	const seen = new Set<string>()
	for (const model of handy.models) {
		for (const file of Object.values(model.files as Record<string, { filename: string }>)) seen.add(fileIdentity(model, file))
	}
	const merged = [...handy.models]
	for (const model of vibe.models) {
		const files = Object.values(model.files as Record<string, { filename: string }>)
		const novel = files.filter((file) => !seen.has(fileIdentity(model, file)))
		// A vibe entry whose files all exist in the handy layer is dropped; a partial
		// overlap is skipped whole, the way the script and `catalog.ts` treat it.
		if (files.length === 0 || novel.length !== files.length) continue
		for (const file of files) seen.add(fileIdentity(model, file))
		merged.push(model)
	}
	return merged.map((model) => model.id as string)
}

function pairs(entries: Array<{ name: string; version: string }>): string[] {
	return entries.map((entry) => `${entry.name}@${entry.version}`).sort()
}

describe('the acknowledgments data', () => {
	it('credits exactly the crates the workspaces lock', () => {
		expect(pairs(data.cargo)).toEqual([...cargoPairs()].sort())
	})

	it('credits exactly the packages the pnpm locks install', () => {
		expect(pairs(data.npm)).toEqual([...pnpmPairs()].sort())
	})

	it('credits exactly the packages the uv project locks', () => {
		expect(pairs(data.python)).toEqual([...uvPairs()].sort())
	})

	it('credits every model the merged catalog offers', () => {
		expect(data.models.map((model) => model.id).sort()).toEqual(modelIds().sort())
	})

	it('links every entry to an upstream address', () => {
		for (const section of ['cargo', 'npm', 'python', 'models'] as const) {
			for (const entry of data[section]) {
				expect(entry.url, `${section} ${'name' in entry ? entry.name : entry.id}`).toMatch(/^https:\/\//)
			}
		}
	})
})

describe('the acknowledgments page is where the credits point', () => {
	it('is the page the router serves at /acknowledgments', () => {
		expect(readFileSync(join(SITE, 'src/App.tsx'), 'utf8')).toMatch(/path="acknowledgments"/)
	})

	it('is linked from the README Credits section at the site address it is published at', () => {
		const readme = read('README.md')
		const credits = readme.slice(readme.indexOf('## Credits'), readme.indexOf('## Screenshots'))
		expect(credits).toContain('https://kisev.github.io/vibe/acknowledgments')
	})
})

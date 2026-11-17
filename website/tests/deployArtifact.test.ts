import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { developmentLinks } from '~/lib/site'

/**
 * One deploy publishes one build, from `main`, at `/vibe/`. The dev channel is
 * linked, not rebuilt: the Development page points at the files on `dev` in
 * GitHub, so its content is visible without a site deploy.
 *
 * These tests run in Node: they read the deploy inputs and the built artifact
 * (when a build is present) instead of spinning up Vite.
 */
const SITE = fileURLToPath(new URL('..', import.meta.url))
const ROOT = fileURLToPath(new URL('../..', import.meta.url))

function read(path: string): string {
	return readFileSync(path, 'utf8')
}

const workflow = read(join(ROOT, '.github/workflows/website.yml'))
const buildScript = read(join(ROOT, 'scripts/website_build.sh'))
const viteConfig = read(join(SITE, 'vite.config.ts'))
const packageJSON = JSON.parse(read(join(SITE, 'package.json'))) as { scripts: Record<string, string> }

describe('the deploy publishes one build', () => {
	it('builds and uploads only the production output', () => {
		expect(workflow).toContain('path: website/dist\n')
		expect(workflow).toContain('task website:build')
		expect(workflow).not.toMatch(/dev-src|dist-dev|dist-site|website:assemble|build:dev/)
		expect(workflow).not.toMatch(/Checkout dev|Build dev site|Assemble the deploy artifact/)
		expect(workflow).toContain('Require a main ref')
	})

	it('no longer carries the assembly script or a dev variant', () => {
		expect(existsSync(join(ROOT, 'scripts/website_assemble.sh'))).toBe(false)
		expect(packageJSON.scripts['build:dev']).toBeUndefined()
		expect(buildScript).not.toMatch(/VITE_SITE_BASE|VITE_SITE_ROUTER|build:dev|dist-dev/)
		expect(viteConfig).not.toMatch(/VITE_SITE_BASE|VITE_SITE_ROUTER/)
	})

	it('ships no dev/ directory in the built artifact', () => {
		const dist = join(SITE, 'dist')
		// The artifact is not built in every test run, so the static inputs above
		// carry the contract; when a build is present, check the output directly.
		if (existsSync(dist)) {
			expect(existsSync(join(dist, 'dev'))).toBe(false)
			expect(existsSync(join(dist, 'index.html'))).toBe(true)
		}
	})

	it('removes the hash-router surface from the app', () => {
		for (const file of ['src/App.tsx', 'src/pages/Docs.tsx', 'src/pages/Changelog.tsx', 'src/components/DocViewer.tsx', 'src/components/Layout.tsx']) {
			expect(read(join(SITE, file)), file).not.toMatch(/HashRouter|siteRouter|VITE_SITE_ROUTER|DevBanner/)
		}
	})
})

describe('the dev channel is linked', () => {
	it('opens the unreleased notes, the changes and the commits on dev', () => {
		const byKey = Object.fromEntries(developmentLinks.map((link) => [link.key, link.href]))

		expect(byKey.changelog).toBe('https://github.com/kisev/vibe/blob/dev/i18n/changelog/unreleased.md')
		expect(byKey.changes).toBe('https://github.com/kisev/vibe/tree/dev/openspec/changes')
		expect(byKey.commits).toBe('https://github.com/kisev/vibe/commits/dev')
	})

	it('links the generated dev updater manifest where it is published', () => {
		// `scripts/dev_manifest.py` writes `website/public/updater/dev.json` at build
		// time; it is generated, never committed to `dev`, so the manifest's live
		// address is the deployed one.
		expect(developmentLinks.find((link) => link.key === 'manifest')?.href).toBe('/vibe/updater/dev.json')
	})

	it('never links the removed /vibe/dev/ preview', () => {
		for (const link of developmentLinks) {
			expect(link.href, link.key).not.toContain('/vibe/dev/')
		}
	})
})

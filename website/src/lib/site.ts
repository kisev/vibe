import { productionBase } from './siteBase'

/** The fork's repository — the one GitHub address the site publishes. */
export const githubRepoURL = 'https://github.com/kisev/vibe'

/** The original project this fork continues, credited on every surface a visitor meets first. */
export const upstreamRepoURL = 'https://github.com/thewh1teagle/vibe'

/** The original author's profile. */
export const upstreamAuthorURL = 'https://github.com/thewh1teagle'

/** Where a visitor reports a problem or asks a question. */
export const githubIssuesURL = `${githubRepoURL}/issues`

/** The `dev` branch's file browser, for prose a visitor reads as it stands. */
export const devBranchURL = `${githubRepoURL}/tree/dev`

/** A file on `dev`, shown by GitHub rather than copied into this site's build. */
export function devFileURL(path: string): string {
	return `${githubRepoURL}/blob/dev/${path}`
}

/** A directory on `dev`. */
export function devDirectoryURL(path: string): string {
	return `${githubRepoURL}/tree/dev/${path.replace(/\/+$/, '')}`
}

/** The branch's recent commits. */
export const devCommitsURL = `${githubRepoURL}/commits/dev`

/**
 * The dev updater manifest the deployed site serves. `scripts/dev_manifest.py`
 * writes it from the newest complete dev release; it is generated, never
 * committed to `dev`, so this is the only address where it exists.
 */
export const devManifestURL = `${productionBase}updater/dev.json`

export interface DevelopmentLink {
	key: 'changelog' | 'changes' | 'manifest' | 'commits'
	href: string
}

/**
 * What the Development page offers. Three links open the `dev` branch's current
 * content on GitHub with no site build; the manifest link is the dev channel's
 * generated manifest, which the deploy refreshes.
 */
export const developmentLinks: readonly DevelopmentLink[] = [
	{ key: 'changelog', href: devFileURL('i18n/changelog/unreleased.md') },
	{ key: 'changes', href: devDirectoryURL('openspec/changes') },
	{ key: 'manifest', href: devManifestURL },
	{ key: 'commits', href: devCommitsURL },
]

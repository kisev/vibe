import { invoke } from '@tauri-apps/api/core'
import * as fsExt from '@tauri-apps/plugin-fs'
import { load } from '@tauri-apps/plugin-store'
import * as config from './config'
import { NamedPath } from './types'

export function openSettingsSection(scrollTo: string) {
	window.dispatchEvent(new CustomEvent('vibe:open-settings', { detail: { scrollTo } }))
}

export async function resetApp() {
	const modelPath = localStorage.getItem('model_path')
	try {
		const store = await load(config.storeFilename)
		await store.clear()
		if (modelPath) {
			try {
				await fsExt.remove(modelPath)
			} catch (e) {
				console.error(e)
			}
		}
	} catch (e) {
		console.error(e)
	} finally {
		localStorage.clear()
		location.href = '/setup'
	}
}

/** The issue the app previews and, after the person agrees, opens. Built in Rust so the preview and the URL are one string. */
export interface IssueReport {
	title: string
	body: string
	url: string
}

/** The trimmed, scrubbed issue body; `extra` is the error dialog's own text, included before the log. */
export async function prepareIssueReport(extra?: string): Promise<IssueReport> {
	return await invoke<IssueReport>('prepare_issue_report', { extra: extra ?? null })
}

/** What the debug archive will contain, listed before anything is written. */
export async function debugBundleContents(): Promise<string[]> {
	return await invoke<string[]>('debug_bundle_contents')
}

/** Writes the archive locally and reveals it; returns its path. Nothing leaves the machine. */
export async function prepareDebugBundle(): Promise<string> {
	return await invoke<string>('prepare_debug_bundle')
}

export async function openPath(path: NamedPath) {
	await invoke('open_path', { path: path.path })
}

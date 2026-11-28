import { invoke } from '@tauri-apps/api/core'
import { join } from '@tauri-apps/api/path'
import { ask } from '@tauri-apps/plugin-dialog'
import { toast } from 'sonner'
import { m } from '~/paraglide/messages.js'
import { catalogFileOf, diarizationEntryFor, fileUrl } from '~/lib/catalog'
import * as config from '~/lib/config'
import { deleteModelFile, downloadModel, isModelFileUsable } from '~/lib/model'

export type DiarizationMigration =
	| 'not-needed' // speaker detection off: nothing to revalidate
	| 'installed' // the current model is already on disk
	| 'migrated' // replacement downloaded, legacy files cleaned up
	| 'declined' // offer declined or download failed: preference disabled

/**
 * Remove the superseded diarization artifacts once the current model is usable — the case where
 * no replacement download will ever run to clean them up. Startup calls this whatever the
 * speaker-separation preference says: the files are dead weight with the switch on or off, and
 * only the current model being absent makes them the thing the app might still need.
 */
export async function sweepLegacyDiarizationFiles(diarizationModelId: string): Promise<void> {
	const entry = diarizationEntryFor(diarizationModelId)
	const file = entry ? catalogFileOf(entry) : undefined
	if (!file) return
	const modelsFolder = await invoke<string>('get_models_folder')
	const modelPath = await join(modelsFolder, file.filename)
	if (await isModelFileUsable(modelPath)) await cleanupLegacyDiarizationFiles(modelsFolder)
}

/**
 * The diarization model changed format with the unified engine, but the download gate only runs
 * when the switch is toggled — a preference that predates the change points at a file that is no
 * longer downloaded, and the server logs the load error away, silently dropping speakers. This
 * revalidates the persisted preference at startup: one download offer, keep the preference on
 * success, disable it with a notice when the user declines.
 */
export async function runDiarizationMigration(diarizeEnabled: boolean, diarizationModelId: string, disable: () => void): Promise<DiarizationMigration> {
	if (!diarizeEnabled) return 'not-needed'
	// The selection is resolved as the request resolves it: a switched entry's own file is what
	// gets revalidated, so this never replaces a working selection with the default entry.
	const entry = diarizationEntryFor(diarizationModelId)
	const file = entry ? catalogFileOf(entry) : undefined
	if (!entry || !file) {
		disable()
		toast.info(m.diarizationMigratedOff())
		return 'declined'
	}
	const modelsFolder = await invoke<string>('get_models_folder')
	const modelPath = await join(modelsFolder, file.filename)
	if (await isModelFileUsable(modelPath)) {
		// The replacement is already in place — a fresh install, or the download gate ran
		// before this migration. The superseded artifacts are still dead weight; sweep them.
		await cleanupLegacyDiarizationFiles(modelsFolder)
		return 'installed'
	}

	const confirmed = await ask(m.diarizationMigrateQuestion(), { title: m.diarization(), kind: 'info' })
	if (!confirmed) {
		disable()
		toast.info(m.diarizationMigratedOff())
		return 'declined'
	}

	let downloaded: string | null = null
	let failure: string | null = null
	try {
		downloaded = await downloadModel(
			{ url: fileUrl(entry, file), size: file.size, sha256: file.sha256 },
			{ displayName: file.filename },
		)
	} catch (error) {
		// A thrown download (network, disk) must land in the same branch as a refusal: otherwise
		// the preference stays on pointing at a file that is not there.
		console.error('diarization model download failed:', error)
		failure = String(error)
	}
	if (!downloaded) {
		disable()
		toast.error(failure ?? m.diarizationMigratedOff())
		return 'declined'
	}
	await cleanupLegacyDiarizationFiles(modelsFolder)
	toast.success(m.downloadComplete())
	return 'migrated'
}

/** Best effort: a leftover artifact only wastes disk space, it must not fail the migration. */
async function cleanupLegacyDiarizationFiles(modelsFolder: string) {
	for (const filename of config.legacyDiarizationFilenames) {
		try {
			await deleteModelFile(await join(modelsFolder, filename))
		} catch {
			// already gone, or removal refused — nothing to recover
		}
	}
}

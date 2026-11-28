import { invoke } from '@tauri-apps/api/core'
import { join } from '@tauri-apps/api/path'
import { ask } from '@tauri-apps/plugin-dialog'
import { toast } from 'sonner'
import { m } from '~/paraglide/messages.js'
import { diarizationFileFor, fileUrl, sizeMb } from '~/lib/catalog'
import * as config from '~/lib/config'
import { deleteModelFile, downloadModel, isModelFileUsable } from '~/lib/model'

export type DiarizationMigration =
	| 'not-needed' // speaker detection off: nothing to revalidate
	| 'installed' // the current model is already on disk
	| 'migrated' // replacement downloaded, legacy files cleaned up
	| 'declined' // offer declined or download failed: preference disabled
	| 'unresolved' // the catalog has no file for the selection: preference left as it is

/**
 * Remove the superseded diarization artifacts once the current model is usable — the case where
 * no replacement download will ever run to clean them up. Startup calls this whatever the
 * speaker-separation preference says: the files are dead weight with the switch on or off, and
 * only the current model being absent makes them the thing the app might still need.
 */
export async function sweepLegacyDiarizationFiles(diarizationModelId: string): Promise<void> {
	const resolved = diarizationFileFor(diarizationModelId)
	if (!resolved) {
		// Nothing resolvable means no replacement can ever land: leave the legacy files alone, but
		// keep a trace, because the caller only learns about thrown errors.
		console.error('diarization sweep skipped: no catalog file for', diarizationModelId)
		return
	}
	const modelsFolder = await invoke<string>('get_models_folder')
	const modelPath = await join(modelsFolder, resolved.file.filename)
	if (await isModelFileUsable(modelPath)) await cleanupLegacyDiarizationFiles(modelsFolder)
}

/**
 * The diarization model changed format with the unified engine, but the download gate only runs
 * when the switch is toggled — a preference that predates the change points at a file that is no
 * longer downloaded, and the server logs the load error away, silently dropping speakers. This
 * revalidates the persisted preference at startup: one download offer, keep the preference on
 * success, disable it with a notice when the user declines. A selection the catalog cannot resolve
 * is a data condition, not a refusal, so the preference is left untouched and the skip is logged.
 */
export async function runDiarizationMigration(diarizeEnabled: boolean, diarizationModelId: string, disable: () => void): Promise<DiarizationMigration> {
	if (!diarizeEnabled) return 'not-needed'
	// The selection is resolved as the request resolves it: a switched entry's own file is what
	// gets revalidated, so this never replaces a working selection with the default entry.
	const resolved = diarizationFileFor(diarizationModelId)
	if (!resolved) {
		// An unresolvable selection is a catalog condition, not a refusal: leave the preference
		// as it is (the request path drops a missing model) and keep the trace.
		console.error('diarization migration skipped: no catalog file for', diarizationModelId)
		return 'unresolved'
	}
	const { entry, file } = resolved
	const modelsFolder = await invoke<string>('get_models_folder')
	const modelPath = await join(modelsFolder, file.filename)
	if (await isModelFileUsable(modelPath)) {
		// The replacement is already in place — a fresh install, or the download gate ran
		// before this migration. The superseded artifacts are still dead weight; sweep them.
		await cleanupLegacyDiarizationFiles(modelsFolder)
		return 'installed'
	}

	const confirmed = await ask(m.diarizationDownloadQuestion({ name: entry.name, size: sizeMb(file.size) }), { title: m.diarization(), kind: 'info' })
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

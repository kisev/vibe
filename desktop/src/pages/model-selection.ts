import { invoke } from '@tauri-apps/api/core'
import { join } from '@tauri-apps/api/path'
import { ask } from '@tauri-apps/plugin-dialog'
import { toast } from 'sonner'
import { m } from '~/paraglide/messages.js'
import { diarizationFileFor, embeddingFileFor, fileUrl, type SelectedCatalogFile, vadFileFor } from '~/lib/catalog'
import * as config from '~/lib/config'
import { downloadModel, getModelsFolder, isModelFileUsable, requiresVad, type ModelMetadata } from '~/lib/model'
import { ensureVadModel } from '~/lib/vad'
import { errorMessage } from '~/lib/errors'

/** The user dismissed the model download on purpose: no failure to report, just no model. */
class VadDownloadCancelled extends Error {}

/** The selections a role will request, and whether the role is switched on at all. */
export interface SelectedSupportModels {
	diarizationModelId: string
	embeddingModelId: string
	vadModelId: string
	diarizeEnabled: boolean
	voiceMemoryEnabled: boolean
}

/**
 * Install the support models the selections point at after the first-run setup download. Setup
 * used to fetch only the speech-to-text model, so the diarization and voice-profile selections
 * kept pointing at files that were never downloaded and the models page showed them as active and
 * missing at once. On a fresh install the selections are the defaults, so this is the rest of the
 * default set; on a re-download of a corrupt model only the switched-on roles are checked, so a
 * disabled feature never costs a transfer it would not use. Both are optional and degrade
 * cleanly, so a failure is logged and leaves the row in its download state instead of blocking the
 * app; missing files are the only downloads started, with the catalog's own size and hash.
 */
export async function ensureSelectedSupportModels(selected: SelectedSupportModels, isCancelled: () => boolean = () => false): Promise<void> {
	let folder: string
	try {
		folder = await getModelsFolder()
	} catch (error) {
		console.error('failed to resolve the models folder for the support models:', error)
		return
	}
	// Resolved exactly as the transcription request resolvers do, so the installed file is the one
	// a run will ask for: the diarization role falls back to the default entry, and an unknown
	// embedding id names nothing.
	const diarize = diarizationFileFor(selected.diarizationModelId)
	const embedding = embeddingFileFor(selected.embeddingModelId)
	const vad = vadFileFor(selected.vadModelId)

	async function install(resolved: SelectedCatalogFile | undefined) {
		if (!resolved || isCancelled()) return
		const { entry, file } = resolved
		try {
			const path = await join(folder, file.filename)
			// The usability check is an IPC round trip, and a cancel fires a one-shot abort: look
			// again before starting a transfer that would then run unattended.
			if (isCancelled() || (await isModelFileUsable(path).catch(() => false)) || isCancelled()) return
			// The canonical name is pinned: a first run has nothing to collide with, and a corrupt
			// leftover under that name must be replaced, not duplicated beside.
			const downloaded = await downloadModel(
				{ url: fileUrl(entry, file), size: file.size, sha256: file.sha256 },
				{ displayName: file.filename, replacePath: path },
			)
			// A cancelled transfer resolves to null and fires no further abort: the caller's
			// cancel must stop the chain here rather than start the next model.
			if (!downloaded) return
		} catch (error) {
			console.error(`failed to download the selected ${entry.role} model:`, error)
			// The row keeps its download action, but the transfer is otherwise silent: say it failed.
			toast.error(m.modelDownloadFailed())
		}
	}

	// One at a time: the setup screen shows the latest-touched file, so overlapping transfers
	// would make its single progress bar jump between them. The VAD comes first: every
	// bounded speech-to-text model needs it, whatever the speaker switches say.
	if (isCancelled()) return
	await install(vad)
	if (isCancelled()) return
	if (selected.diarizeEnabled) await install(diarize)
	if (isCancelled()) return
	// The request sends an embedding only with diarization on, so neither does this install.
	if (selected.voiceMemoryEnabled && selected.diarizeEnabled) await install(embedding)
}

/**
 * Make sure the Silero VAD model a transcription model needs is present, asking before the
 * download. A model that does not require VAD passes without an IPC call. A cancelled or failed
 * download returns false, so the caller leaves the model unselected instead of persisting one
 * that cannot run.
 */
export async function ensureRequiredVadModel(metadata: ModelMetadata | null, vadModelId: string | null | undefined = null): Promise<boolean> {
	if (!requiresVad(metadata?.capabilities)) return true
	try {
		// The selected VAD entry, or the Silero container when the id names no entry: the
		// same resolution a request applies, so the gate downloads what the request will send.
		const selected = vadFileFor(vadModelId)
		const modelsFolder = await invoke<string>('get_models_folder')
		const vadPath = await join(modelsFolder, selected?.file.filename ?? config.vadModelFilename)
		return await ensureVadModel({
			metadata,
			vadPath,
			isUsable: isModelFileUsable,
			confirm: () => ask(m.downloadRequiredVadModelQuestion(), { title: m.downloadRequiredVadModel(), kind: 'info' }),
			download: async (url, path) => {
				const displayName = selected?.entry.name ?? 'Silero VAD'
				const downloaded = await downloadModel(selected ? fileUrl(selected.entry, selected.file) : url, { replacePath: path, displayName })
				// A cancelled download resolves to null: the gate must not treat that as installed.
				if (!downloaded) throw new VadDownloadCancelled('VAD model download was cancelled')
				toast.success(m.downloadComplete())
			},
		})
	} catch (error) {
		if (!(error instanceof VadDownloadCancelled)) {
			console.error('failed to prepare the required VAD model:', error)
			toast.error(errorMessage(error))
		}
		return false
	}
}

// The voice-activity detector is a catalog entry like the diarization and
// voice-profile models: the one a bounded speech-to-text model cuts its input
// by. Nemotron-3 is the default — the same file as the diarization model — so
// nothing a transcript depends on stays a hidden prerequisite.
import { useMemo } from 'react'
import { toast } from 'sonner'
import { m } from '~/paraglide/messages.js'
import { openPath } from '~/lib/app'
import { diarizationFileFor, vadCatalog, vadFileFor, fileUrl, type CatalogFileEntry, type CatalogModel } from '~/lib/catalog'
import { deleteModelFile, downloadModel } from '~/lib/model'
import { basename } from '~/lib/path'
import { errorMessage } from '~/lib/errors'
import { usePreferenceProvider } from '~/providers/preference'
import { ModelsCatalogSection, useCatalogFiles } from './models-catalog'
import { announceDiarizeModelChanged, useActiveEntry } from './models-speaker'

/** Voice activity detection: the detector the next transcription sends. */
export function ModelsVadSection() {
	const preference = usePreferenceProvider()
	const models = useMemo(() => vadCatalog(), [])
	const { installed, checked, refresh } = useCatalogFiles(models)
	const { activeId, activePath } = useActiveEntry(models, preference.vadModelId, vadFileFor, installed)
	// The default VAD is the same file the diarization role resolves to, so this section must not
	// delete it: the diarization transcripts would silently lose their model with the VAD's.
	const diarizationFilename = useMemo(
		() => diarizationFileFor(preference.diarizationModelId)?.file.filename ?? null,
		[preference.diarizationModelId],
	)

	async function download(model: CatalogModel, file: CatalogFileEntry) {
		try {
			const path = await downloadModel({ url: fileUrl(model, file), size: file.size, sha256: file.sha256 }, { displayName: file.filename })
			if (path) {
				toast.success(m.downloadComplete())
				// The default VAD is the diarization model's file: that section re-checks when it lands.
				announceDiarizeModelChanged()
				await refresh()
			}
		} catch (error) {
			toast.error(errorMessage(error))
		}
	}

	async function remove(paths: string[]) {
		try {
			await Promise.all(paths.map((path) => deleteModelFile(path)))
			toast.success(m.catalogDeleted())
			announceDiarizeModelChanged()
			await refresh()
		} catch (error) {
			toast.error(errorMessage(error))
		}
	}

	return (
		<ModelsCatalogSection
			title={m.supportModels()}
			description={m.infoSupportModels()}
			models={models}
			installed={installed}
			activeId={activeId}
			activePath={activePath}
			checked={checked}
			onSelect={(model) => preference.setVadModelId(model.id)}
			onDownload={(model, file) => void download(model, file)}
			onDelete={(paths) => void remove(paths)}
			onReveal={(entry) => void openPath({ name: entry.name, path: entry.path })}
			isPathProtected={(path) => diarizationFilename !== null && basename(path) === diarizationFilename}
		/>
	)
}

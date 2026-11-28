// Diarization and voice-profile models are catalog entries like any other, but
// their role is different: one picks who spoke when, the other feeds voice
// memory. Each role gets its own compact section and its own active selection.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { join } from '@tauri-apps/api/path'
import { toast } from 'sonner'
import { m } from '~/paraglide/messages.js'
import { openPath } from '~/lib/app'
import { catalogFileOf, diarizationEntryFor, diarizeCatalog, embeddingCatalog, embeddingEntryFor, fileUrl, type CatalogFileEntry, type CatalogModel } from '~/lib/catalog'
import { downloadSnapshot, subscribeDownloads } from '~/lib/downloads'
import { deleteModelFile, downloadModel, isModelFileUsable } from '~/lib/model'
import { errorMessage } from '~/lib/errors'
import type { NamedPath } from '~/lib/types'
import { usePreferenceProvider } from '~/providers/preference'
import { ModelsCatalogSection, useCatalogFiles } from './models-catalog'

export interface DiarizationModel {
	/** Absolute path of the file in the configured models folder, or null when the check failed. */
	path: string | null
	installed: boolean
	/** False until the first check resolves, so a row shows a spinner instead of a false "missing". */
	checked: boolean
	refresh: () => Promise<void>
}

/** Fired in this window after a diarization model lands, so every section that mirrors it revalidates. */
const DIARIZE_MODEL_CHANGED_EVENT = 'vibe:diarize-model-changed'

function announceDiarizeModelChanged() {
	window.dispatchEvent(new Event(DIARIZE_MODEL_CHANGED_EVENT))
}

/**
 * The active entry of a role and the installed path behind it, resolved exactly as the
 * transcription request resolves it. Both role sections read their selection through this, so a
 * stale or empty id marks the entry the request actually falls back to.
 */
function useActiveEntry(
	models: CatalogModel[],
	id: string | null | undefined,
	resolve: (id: string | null | undefined, models: readonly CatalogModel[]) => CatalogModel | undefined,
	installed: Map<string, NamedPath>,
) {
	const selected = useMemo(() => resolve(id, models), [resolve, id, models])
	const activeId = selected?.id ?? null
	const activePath = useMemo(() => {
		const file = selected ? catalogFileOf(selected) : undefined
		return file ? (installed.get(file.filename)?.path ?? null) : null
	}, [selected, installed])
	return { selected, activeId, activePath }
}

/**
 * Availability of the selected diarization model, shared by the comparison lab.
 * One hook owns the check so a download or a removal in the models section is
 * visible without leaving Settings.
 */
export function useDiarizationModel(): DiarizationModel {
	const preference = usePreferenceProvider()
	const [state, setState] = useState<Omit<DiarizationModel, 'refresh'>>({ path: null, installed: false, checked: false })
	const filename = useMemo(() => {
		const entry = diarizationEntryFor(preference.diarizationModelId)
		return entry ? (catalogFileOf(entry)?.filename ?? null) : null
	}, [preference.diarizationModelId])

	const refresh = useCallback(async () => {
		if (!filename) {
			setState({ path: null, installed: false, checked: true })
			return
		}
		try {
			const path = await join(await invoke<string>('get_models_folder'), filename)
			const installed = await isModelFileUsable(path)
			setState({ path, installed, checked: true })
		} catch (error) {
			// A refused check is not an installed model: fall back to the download offer, not a spinner.
			console.error('failed to check the speaker-separation model:', error)
			setState({ path: null, installed: false, checked: true })
		}
	}, [filename])

	useEffect(() => {
		void refresh()
		// The file can be downloaded by another section, or copied in while the app was in the background.
		const onChanged = () => void refresh()
		window.addEventListener(DIARIZE_MODEL_CHANGED_EVENT, onChanged)
		window.addEventListener('focus', onChanged)
		const unsubscribe = subscribeDownloads(() => {
			// Only the last in-flight download finishing can mean the model has landed.
			if (downloadSnapshot().count === 0) void refresh()
		})
		return () => {
			window.removeEventListener(DIARIZE_MODEL_CHANGED_EVENT, onChanged)
			window.removeEventListener('focus', onChanged)
			unsubscribe()
		}
	}, [refresh])

	// The diarization gate in Tuning downloads the model without leaving Settings (so no focus
	// event) and flips the preference only after the download landed; the startup migration
	// downloads it through the shared registry instead. Either is a signal to look again.
	useEffect(() => {
		if (preference.diarizeEnabled) void refresh()
	}, [preference.diarizeEnabled, refresh])

	return { ...state, refresh }
}

/**
 * Diarization: who spoke when. Two catalog entries install, select, reveal and
 * delete like ASR models; the selected one is what the next transcription sends.
 */
export function ModelsDiarizationSection() {
	const preference = usePreferenceProvider()
	const models = useMemo(() => diarizeCatalog(), [])
	const { installed, checked, refresh } = useCatalogFiles(models)
	const { activeId, activePath } = useActiveEntry(models, preference.diarizationModelId, diarizationEntryFor, installed)

	async function download(model: CatalogModel, file: CatalogFileEntry) {
		try {
			const path = await downloadModel(
				{ url: fileUrl(model, file), size: file.size, sha256: file.sha256 },
				{ displayName: file.filename },
			)
			if (path) {
				toast.success(m.downloadComplete())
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
			title={m.diarization()}
			description={m.infoDiarization()}
			models={models}
			installed={installed}
			activeId={activeId}
			activePath={activePath}
			checked={checked}
			onSelect={(model) => preference.setDiarizationModelId(model.id)}
			onDownload={(model, file) => void download(model, file)}
			onDelete={(paths) => void remove(paths)}
			onReveal={(entry) => void openPath({ name: entry.name, path: entry.path })}
		/>
	)
}

/**
 * Voice profiles: the embedding model that turns a diarized voice into a vector.
 * Its catalog holds a single entry today; the compact rows leave room for more
 * without a layout change.
 */
export function ModelsVoiceProfilesSection() {
	const preference = usePreferenceProvider()
	const models = useMemo(() => embeddingCatalog(), [])
	const { installed, checked, refresh } = useCatalogFiles(models)
	// The embedding request has no default fallback: an unknown id sends nothing, so nothing is
	// marked active either.
	const { activeId, activePath } = useActiveEntry(models, preference.embeddingModelId, embeddingEntryFor, installed)

	async function download(model: CatalogModel, file: CatalogFileEntry) {
		try {
			const path = await downloadModel(
				{ url: fileUrl(model, file), size: file.size, sha256: file.sha256 },
				{ displayName: file.filename },
			)
			if (path) {
				toast.success(m.downloadComplete())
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
			await refresh()
		} catch (error) {
			toast.error(errorMessage(error))
		}
	}

	return (
		<ModelsCatalogSection
			title={m.voiceProfiles()}
			description={m.speakerEmbeddingModelInfo()}
			models={models}
			installed={installed}
			activeId={activeId}
			activePath={activePath}
			checked={checked}
			onSelect={(model) => preference.setEmbeddingModelId(model.id)}
			onDownload={(model, file) => void download(model, file)}
			onDelete={(paths) => void remove(paths)}
			onReveal={(entry) => void openPath({ name: entry.name, path: entry.path })}
		/>
	)
}

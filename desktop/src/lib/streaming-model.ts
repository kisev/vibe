import { useCallback, useEffect, useState } from 'react'
import { asrCatalog, defaultQuant, fileUrl, type CatalogFileEntry, type CatalogModel } from './catalog'
import { downloadSnapshot, subscribeDownloads } from './downloads'
import { downloadModel, getModelDisplayName, getModelsFolder, listInstalledModels } from './model'

/**
 * The catalog entry the live assistant prefers. It is a 0.6B streaming model: small enough to run
 * beside the recording and quick enough for the windowed loop.
 */
export const PREFERRED_STREAMING_MODEL_ID = 'nemotron-3.5-asr-streaming-0.6b'

/** Every speech model that can be asked for live windows, preferred entry first. */
export function streamingModels(): CatalogModel[] {
	const models = asrCatalog().filter((model) => model.capabilities.streaming)
	const preferred = models.filter((model) => model.id === PREFERRED_STREAMING_MODEL_ID)
	return [...preferred, ...models.filter((model) => model.id !== PREFERRED_STREAMING_MODEL_ID)]
}

/** The entry to offer when nothing streaming is installed; null means the catalog has none. */
export function preferredStreamingModel(): CatalogModel | null {
	return streamingModels()[0] ?? null
}

export interface ResolvedStreamingModel {
	model: CatalogModel
	quant: string
	file: CatalogFileEntry
	path: string
	displayName: string
}

/**
 * The first installed streaming model, by preference. A file that fails its integrity check is
 * skipped, so a hanging selector can never point the live loop at a broken file.
 */
export async function resolveStreamingModel(): Promise<ResolvedStreamingModel | null> {
	let folder: string
	try {
		folder = await getModelsFolder()
	} catch {
		return null
	}
	// One folder scan is enough: asking the backend about every catalog file on each window
	// focus would be dozens of round trips for no extra certainty.
	const installed = await listInstalledModels(folder).catch(() => [])
	const byName = new Map(installed.filter((entry) => entry.valid).map((entry) => [entry.name, entry.path]))
	for (const model of streamingModels()) {
		const preferred = defaultQuant(model)
		const quants = [preferred, ...Object.keys(model.files).filter((quant) => quant !== preferred)]
		for (const quant of quants) {
			const file = model.files[quant]
			if (!file) continue
			const path = byName.get(file.filename)
			if (path) {
				return { model, quant, file, path, displayName: getModelDisplayName(file.filename) }
			}
		}
	}
	return null
}

export type StreamingModelState =
	| { status: 'checking' }
	| { status: 'missing'; model: CatalogModel | null }
	| { status: 'ready'; model: CatalogModel; quant: string; path: string; displayName: string }

/** Download the entry the settings offer when no streaming model is installed yet. */
export async function downloadStreamingModel(model: CatalogModel | null = preferredStreamingModel()): Promise<string | null> {
	if (!model) return null
	const quant = defaultQuant(model)
	const file = model.files[quant] ?? Object.values(model.files)[0]
	if (!file) return null
	return downloadModel({ url: fileUrl(model, file), size: file.size, sha256: file.sha256 }, { displayName: model.name })
}

/**
 * The streaming model the live loop may use. Re-checked on focus and after a download lands, so
 * a settings download flips the gate without a restart.
 */
export function useStreamingModel(): { state: StreamingModelState; refresh: () => Promise<void> } {
	const [state, setState] = useState<StreamingModelState>({ status: 'checking' })

	const refresh = useCallback(async () => {
		const resolved = await resolveStreamingModel()
		setState(resolved ? { status: 'ready', ...resolved } : { status: 'missing', model: preferredStreamingModel() })
	}, [])

	useEffect(() => {
		void refresh()
		const onFocus = () => void refresh()
		window.addEventListener('focus', onFocus)
		const unsubscribe = subscribeDownloads(() => {
			// Only the last in-flight download finishing can mean a streaming file has landed.
			if (downloadSnapshot().count === 0) void refresh()
		})
		return () => {
			window.removeEventListener('focus', onFocus)
			unsubscribe()
		}
	}, [refresh])

	return { state, refresh }
}

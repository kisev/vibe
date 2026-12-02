// The merged model catalog: the vendored handy layer plus the vibe layer.
//
// Identity is provider-qualified: repository + revision + filename. Two
// providers publishing "the same" model are two entries; a file that already
// exists in the handy layer is dropped from the vibe layer (handy wins), so a
// re-mirror never duplicates.
import handyFile from '~/data/handy-catalog.json'
import * as config from './config'
import vibeFile from '~/data/catalog-vibe.json'
import { defaultDiarizationModelId } from './config'

export interface CatalogFileEntry {
	filename: string
	size: number
	sha256: string
}

export interface CatalogCapabilities {
	streaming: boolean
	translate: boolean
	languageDetection: boolean
	timestamps: boolean
}

export interface CatalogModel {
	id: string
	name: string
	description: string
	repository: string
	revision: string
	license: string
	family: string
	parameters: string
	languages: string[]
	capabilities: CatalogCapabilities
	quant: string
	role: 'asr' | 'vad' | 'diarize' | 'langid' | 'embedding'
	curated: boolean
	minEngine: string
	files: Record<string, CatalogFileEntry>
}

/** One model's benchmark row: word error rate per language, speed as realtime factor (higher is faster). */
export interface CatalogBenchmark {
	accuracy: Record<string, { error: number; ciLower?: number }>
	/** Empty for models not benchmarked for speed (e.g. Voxtral-Small-24B-2507). */
	performance: { accelerated?: number; cpu?: number }
}

export interface CatalogData {
	schema: number
	/** transcribe.cpp version the upstream catalog was built against (informational). */
	transcribeCpp?: string
	models: CatalogModel[]
	results: Record<string, CatalogBenchmark>
}

/**
 * The transcribe.cpp build the bundled engine runs; catalog entries gate on it via `minEngine`.
 * Keep in sync with the `transcribe-cpp` pin in server/crates/vibe-server/Cargo.toml and the
 * mirror in scripts/generate-models-docs.mjs.
 */
export const ENGINE_VERSION = '0.4.2'

/** Download URL for one file of an entry. */
export function fileUrl(model: CatalogModel, file: CatalogFileEntry): string {
	return `https://huggingface.co/${model.repository}/resolve/${model.revision}/${file.filename}`
}

/** Provider display name from the repository owner. */
export function providerName(repository: string): string {
	const owner = repository.split('/')[0] ?? repository
	const names: Record<string, string> = {
		'handy-computer': 'Handy',
		'vibe-app': 'Vibe',
		ggerganov: 'whisper.cpp',
		'ivrit-ai': 'Ivrit AI',
		'ggml-org': 'ggml',
	}
	return names[owner] ?? owner
}

/**
 * Handy-layer entries the vibe project publishes — the whisper line its
 * download page has always linked to, as GGUF builds of the `.bin` files the
 * engine refuses. They display under the Vibe provider even though the files
 * live in handy-computer repositories. Ids live here, not in the vendored
 * catalog copy, so a `sync:catalog` refresh cannot drop the attribution; an
 * id that leaves the catalog upstream simply stops matching.
 */
export const VIBE_PICK_IDS: ReadonlySet<string> = new Set([
	'whisper-tiny',
	'whisper-tiny.en',
	'whisper-base',
	'whisper-base.en',
	'whisper-small',
	'whisper-small.en',
	'whisper-medium',
	'whisper-medium.en',
	'whisper-large',
	'whisper-large-v2',
	'whisper-large-v3',
	'whisper-large-v3-turbo',
])

/**
 * The provider an entry is attributed to: an official vibe pick answers
 * "Vibe" whatever repository hosts it, everything else takes the repository
 * owner's display name. The card's link still names the actual repository.
 */
export function providerOf(model: Pick<CatalogModel, 'id' | 'repository'>): string {
	if (VIBE_PICK_IDS.has(model.id)) return 'Vibe'
	return providerName(model.repository)
}

/** The provider-qualified identity of one downloadable file. */
export function identityKey(model: CatalogModel, quant: string): string {
	const file = model.files[quant]
	return file ? `${model.repository}@${model.revision}/${file.filename}` : `${model.repository}@${model.revision}/${model.id}`
}

/**
 * Concatenate both layers, deduplicating by file identity: when every file of
 * a vibe entry already exists in the handy layer the entry is dropped, and a
 * partially overlapping entry keeps only its novel files. VAD entries are kept
 * whole: a VAD choice may name a model another entry already publishes.
 */
export function mergeCatalogs(handy: CatalogData, vibe: { schema: number; models: CatalogModel[] }): CatalogData {
	const seenFiles = new Set<string>()
	for (const model of handy.models) {
		for (const quant of Object.keys(model.files)) seenFiles.add(identityKey(model, quant))
	}
	const models = [...handy.models]
	for (const model of vibe.models) {
		// A VAD entry names a model another entry may already publish (Nemotron-3
		// serves as both the diarizer and the VAD); the alias is the point, not a duplicate.
		if (model.role === 'vad') {
			models.push(model)
			continue
		}
		const novel: Record<string, CatalogFileEntry> = {}
		for (const [quant, file] of Object.entries(model.files)) {
			if (!seenFiles.has(`${model.repository}@${model.revision}/${file.filename}`)) novel[quant] = file
		}
		if (Object.keys(novel).length === 0) continue
		if (Object.keys(novel).length !== Object.keys(model.files).length) {
			console.warn(`catalog: vibe model ${model.id} partially overlaps the handy layer; skipping`)
			continue
		}
		// Register every file, not just the default quant: a later entry reusing another file of
		// this model must count as a duplicate too.
		for (const quant of Object.keys(model.files)) seenFiles.add(identityKey(model, quant))
		models.push(model)
	}
	return { schema: handy.schema, models, results: handy.results ?? {} }
}

export const CATALOG: CatalogData = mergeCatalogs(handyFile as unknown as CatalogData, vibeFile as unknown as { schema: number; models: CatalogModel[] })

/**
 * Entries of one role the bundled engine can load. The catalog is a chooser of
 * models that work here, not an archive: legacy `.bin` containers and families
 * ahead of the engine are filtered out (they stay in the data; the docs
 * generator and tests see the same filter).
 */
export function roleCatalog(role: CatalogModel['role'], catalog: CatalogData = CATALOG): CatalogModel[] {
	return catalog.models.filter((model) => {
		if (model.role !== role) return false
		if (!engineAtLeast(model.minEngine)) return false
		// Silero's VAD ships in its original ggml `.bin` container, which the
		// engine loads for the vad role alone; a GGUF Silero export is a container
		// it does not read. Every other role is GGUF-only.
		const loadable =
			role === 'vad'
				? (file: CatalogFileEntry) => file.filename.endsWith('.bin') || (file.filename.endsWith('.gguf') && model.family !== 'silero_vad')
				: (file: CatalogFileEntry) => file.filename.endsWith('.gguf')
		return Object.values(model.files).every(loadable)
	})
}

/** VAD entries for the support section: the detector that cuts bounded families' input. */
export function vadCatalog(catalog: CatalogData = CATALOG): CatalogModel[] {
	return roleCatalog('vad', catalog)
}

/** ASR entries for the speech-to-text section of the models page. */
export function asrCatalog(catalog: CatalogData = CATALOG): CatalogModel[] {
	return roleCatalog('asr', catalog)
}

/** Diarization entries for the speaker-turns section of the models page. */
export function diarizeCatalog(catalog: CatalogData = CATALOG): CatalogModel[] {
	return roleCatalog('diarize', catalog)
}

/** Embedding entries behind voice profiles. */
export function embeddingCatalog(catalog: CatalogData = CATALOG): CatalogModel[] {
	return roleCatalog('embedding', catalog)
}

/** The role of the catalog entry that publishes a file name, if any. */
export function catalogRoleOf(filename: string, catalog: CatalogData = CATALOG): CatalogModel['role'] | undefined {
	for (const model of catalog.models) {
		if (Object.values(model.files).some((file) => file.filename === filename)) return model.role
	}
	return undefined
}

/** The catalog entry an installed model file matches, by file name. */
export function matchInstalled(filename: string, catalog: CatalogData = CATALOG): { model: CatalogModel; quant: string; file: CatalogFileEntry } | undefined {
	for (const model of asrCatalog(catalog)) {
		for (const [quant, file] of Object.entries(model.files)) {
			if (file.filename === filename) return { model, quant, file }
		}
	}
	return undefined
}

/** Preferred quantization order; the first one the entry ships in wins. */
const QUANT_PREFERENCE = ['Q8_0', 'Q6_K', 'Q5_K_M', 'Q4_K_M', 'F16', 'F32']

/**
 * Speaker embeddings feed a cosine comparison rather than a decoder, and the
 * verification showed Q8_0 moving the pairwise scores by up to 0.016 against
 * 0.0003 for F16, so an embedding entry prefers fidelity over download size.
 */
const EMBEDDING_QUANT_PREFERENCE = ['F16', 'Q8_0', 'F32']

export function defaultQuant(model: CatalogModel): string {
	const preference = model.role === 'embedding' ? EMBEDDING_QUANT_PREFERENCE : QUANT_PREFERENCE
	return preference.find((quant) => model.files[quant]) ?? Object.keys(model.files)[0] ?? model.quant
}

/**
 * The file an entry means when no quantization is chosen: its preferred shipped one. One helper
 * keeps the row's badge, the role's request and the first-run download reading the same entry.
 */
export function catalogFileOf(model: CatalogModel): CatalogFileEntry | undefined {
	// An entry with no files at all names none; every real entry's preferred quant ships.
	return model.files[defaultQuant(model)]
}

/**
 * The diarization entry a selection names: the chosen id, or the default entry when the stored
 * id names nothing. The transcription request, the models page, the first-run install, the
 * toggle gate and the startup migration all resolve through this, so the file that is checked,
 * installed or deleted is always the one a run will ask for.
 */
export function diarizationEntryFor(id: string | null | undefined, models: readonly CatalogModel[] = diarizeCatalog()): CatalogModel | undefined {
	const wanted = id || defaultDiarizationModelId
	return models.find((model) => model.id === wanted) ?? models.find((model) => model.id === defaultDiarizationModelId)
}

/**
 * The VAD entry a selection names: the chosen id, or the default entry when the stored id names
 * nothing — the same rule the diarization role follows, so the models page, the request, the
 * first-run install and the gate all name one file.
 */
export function vadEntryFor(id: string | null | undefined, models: readonly CatalogModel[] = vadCatalog()): CatalogModel | undefined {
	const wanted = id || config.defaultVadModelId
	return models.find((model) => model.id === wanted) ?? models.find((model) => model.id === config.defaultVadModelId)
}

/** The embedding entry a selection names. An unknown id names no model, and the request sends none. */
export function embeddingEntryFor(id: string | null | undefined, models: readonly CatalogModel[] = embeddingCatalog()): CatalogModel | undefined {
	return models.find((model) => model.id === id)
}

/** A resolved role selection: the entry and the file a request will name. */
export interface SelectedCatalogFile {
	entry: CatalogModel
	file: CatalogFileEntry
}

/** The file a resolved entry names, paired with the entry; nothing when it names none. */
function resolvedFile(entry: CatalogModel | undefined): SelectedCatalogFile | undefined {
	const file = entry ? catalogFileOf(entry) : undefined
	return entry && file ? { entry, file } : undefined
}

/** The diarization entry and file a selection resolves to, exactly as a request resolves them. */
export function diarizationFileFor(id: string | null | undefined, models: readonly CatalogModel[] = diarizeCatalog()): SelectedCatalogFile | undefined {
	return resolvedFile(diarizationEntryFor(id, models))
}

/** The embedding entry and file a selection resolves to; an unknown id resolves to nothing. */
export function embeddingFileFor(id: string | null | undefined, models: readonly CatalogModel[] = embeddingCatalog()): SelectedCatalogFile | undefined {
	return resolvedFile(embeddingEntryFor(id, models))
}

/** The VAD entry and file a selection resolves to, exactly as a request resolves them. */
export function vadFileFor(id: string | null | undefined, models: readonly CatalogModel[] = vadCatalog()): SelectedCatalogFile | undefined {
	return resolvedFile(vadEntryFor(id, models))
}

/** The file name a request names as its VAD: the selected entry's, or the default entry's. */
export function vadFilenameFor(id: string | null | undefined): string {
	return vadFileFor(id)?.file.filename ?? config.vadModelFilename
}

/** Short language code from a BCP-47 tag — `en-US` → `en`. The UI shows no regional precision. */
export function baseLanguage(tag: string): string {
	return tag.split(/[-_]/)[0] ?? tag
}

/** File size in whole megabytes (1 MB = 10^6 B, matching how providers label files). */
export function sizeMb(bytes: number): number {
	return Math.round(bytes / 1_000_000)
}

/** `0.2.4`-style dot versions, compared numerically part by part. */
export function engineAtLeast(required: string, engine: string = ENGINE_VERSION): boolean {
	const a = required.split('.').map(Number)
	const b = engine.split('.').map(Number)
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		if ((a[i] ?? 0) !== (b[i] ?? 0)) return (b[i] ?? 0) > (a[i] ?? 0)
	}
	return true
}

export type Availability = { ok: true } | { ok: false; reason: 'engine' | 'format'; requirement: string }

/**
 * Whether the bundled engine can load this file. `minEngine` is the transcribe.cpp
 * version the family needs; `.bin` is the pre-GGUF whisper container the unified
 * engine refuses for ASR (it still loads VAD/diarize `.bin`, but those roles are
 * not in the settings catalog).
 */
export function availability(model: CatalogModel, quant: string): Availability {
	if (!engineAtLeast(model.minEngine)) return { ok: false, reason: 'engine', requirement: model.minEngine }
	const file = model.files[quant]
	if (model.role === 'asr' && file && !file.filename.endsWith('.gguf')) return { ok: false, reason: 'format', requirement: 'GGUF' }
	return { ok: true }
}

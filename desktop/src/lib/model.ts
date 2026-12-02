import { invoke } from '@tauri-apps/api/core'
import * as pathExt from '@tauri-apps/api/path'
import * as fsExt from '@tauri-apps/plugin-fs'
import { catalogRoleOf, matchInstalled } from './catalog'
import { basename } from './path'
import { beginDownload, downloadName, endDownload } from './downloads'
import {
	diarizeModelFilename,
	embeddingModelFilename,
	legacyDiarizationFilenames,
	segmentModelFilename,
	vadModelFilename,
	type ModelDownload,
	type ModelIntegrity,
} from './config'
import { lsFiles } from './fs'
import { NamedPath } from './types'

export const MODEL_EXTENSIONS = ['bin', 'gguf'] as const
export type ModelExtension = (typeof MODEL_EXTENSIONS)[number]

const MODEL_EXTENSION_PATTERN = new RegExp(`\\.(${MODEL_EXTENSIONS.join('|')})$`, 'i')

type DownloadModelResult = { status: 'completed'; path: string } | { status: 'cancelled' }

export function getModelExtension(filename: string): ModelExtension | null {
	const extension = filename.match(MODEL_EXTENSION_PATTERN)?.[1]?.toLowerCase()
	return MODEL_EXTENSIONS.includes(extension as ModelExtension) ? (extension as ModelExtension) : null
}

export function isGgufModel(filename: string) {
	return getModelExtension(filename) === 'gguf'
}

export function randomString(length: number, prefix: string, suffix: string) {
	const chars = 'abcdefghijklmnopqrstuvwxyz0123456789'
	let result = prefix
	for (let i = 0; i < length; i++) {
		result += chars.charAt(Math.floor(Math.random() * chars.length))
	}
	return result + suffix
}

export async function getFilenameFromUrl(url: string) {
	const urlObj = new URL(url)
	const fileName = urlObj.pathname.split('/').pop() || ''
	return fileName
}

/** Quantization suffixes keep their published spelling: `Q8_0`, `Q4_K_M`, `F16`, `BF16`. */
const QUANT_TOKEN = /^(?:q\d+(?:_[a-z0-9]+)+|q\d+|iq\d+(?:_[a-z0-9]+)+|iq\d+|f16|f32|bf16)$/i
/** Tokens that read wrong title-cased: a model's own casing, not the file name's. */
const NAME_TOKENS: Record<string, string> = {
	gigaam: 'GigaAM',
	rnnt: 'RNNT',
	ctc: 'CTC',
	e2e: 'E2E',
	tdt: 'TDT',
	asr: 'ASR',
	vad: 'VAD',
	lm: 'LM',
	nmt: 'NMT',
	ct2: 'CT2',
}
/** Auxiliary models the catalog does not list, named as their projects do. */
const AUXILIARY_NAMES: Record<string, string> = {
	[diarizeModelFilename.toLowerCase()]: 'Nemotron-3-Diarization Q8_0',
	[vadModelFilename.toLowerCase()]: 'Silero VAD v6.2.0',
}

function nameTokens(bare: string) {
	// Underscores are separators in model names, except inside a quantization token,
	// where they are part of the published spelling (`Q8_0`).
	return bare.split(/[-\s]+/).flatMap((chunk) => (QUANT_TOKEN.test(chunk) ? [chunk] : chunk.split(/_+/)))
}

/**
 * A readable name from a model file name alone: quantization stays `Q8_0` rather
 * than `Q8 0`, versions keep their `v`, and known model acronyms keep their casing.
 */
export function getFriendlyModelName(filename: string) {
	const bare = filename.replace(MODEL_EXTENSION_PATTERN, '').replace(/^ggml[-_]?/, '')
	if (!bare || bare === 'model') return 'Custom model'
	return nameTokens(bare)
		.filter(Boolean)
		.map((token) => {
			if (QUANT_TOKEN.test(token)) return token.toUpperCase()
			if (/^v\d+(?:\.\d+)*$/i.test(token)) return token.toLowerCase()
			return NAME_TOKENS[token.toLowerCase()] ?? token.charAt(0).toUpperCase() + token.slice(1)
		})
		.join(' ')
}

/**
 * The name a model file is shown by: the catalog's canonical name and quantization
 * when the file is a catalog artifact, the project's own name for an auxiliary
 * model, and the improved file-name reading for anything else.
 */
export function getModelDisplayName(filename: string) {
	const auxiliary = AUXILIARY_NAMES[filename.toLowerCase()]
	if (auxiliary) return auxiliary
	const match = matchInstalled(filename)
	if (match) return `${match.model.name} · ${match.quant}`
	return getFriendlyModelName(filename)
}

/**
 * The name to show for a model path: the display name the catalog assigned when the
 * path is a known entry, the friendly file-name reading otherwise. One helper so the
 * sidebar rows, the variants bar and the re-run dialogs cannot drift apart.
 */
export function modelDisplayName(displayNames: Record<string, string>, path: string) {
	return displayNames[path] ?? getModelDisplayName(basename(path))
}

/** A model file on disk, together with the verdict of the backend integrity check. */
export interface InstalledModel extends NamedPath {
	valid: boolean
	/** Why the file was rejected — shown to the user so "corrupt" is not a mystery. */
	reason: string | null
}

interface ModelFileCheck {
	path: string
	valid: boolean
	size: number
	reason: string | null
}

export async function getModelsFolder() {
	return invoke<string>('get_models_folder')
}

/**
 * Size and magic bytes of every given file, checked by the backend. A backend failure fails open:
 * losing the check is better than hiding models the user actually has.
 */
export async function checkModelFiles(paths: string[]): Promise<ModelFileCheck[]> {
	if (paths.length === 0) return []
	try {
		return await invoke<ModelFileCheck[]>('check_model_files', { paths })
	} catch (error) {
		console.error('failed to check model files:', error)
		return paths.map((path) => ({ path, valid: true, size: 0, reason: null }))
	}
}

/** Delete leftover `*.part` files — partial downloads cannot be resumed, so they only take space. */
export async function cleanupPartialDownloads(folder?: string): Promise<string[]> {
	try {
		return await invoke<string[]>('cleanup_partial_downloads', { folder: folder ?? (await getModelsFolder()) })
	} catch (error) {
		console.error('failed to clean up partial downloads:', error)
		return []
	}
}

/**
 * Support models that share the models folder — and, for the Silero VAD, even the GGML magic — but
 * are never transcription models. The gates that need them address them by exact path, so leaving
 * them out of this listing does not make them look missing.
 */
const AUXILIARY_MODEL_FILENAMES = [vadModelFilename, diarizeModelFilename, ...legacyDiarizationFilenames, embeddingModelFilename, segmentModelFilename]

export function isAuxiliaryModelFile(filename: string) {
	if (AUXILIARY_MODEL_FILENAMES.some((auxiliary) => auxiliary.toLowerCase() === filename.toLowerCase())) return true
	// Diarization and embedding entries live in the catalog but are never transcription
	// models: keep them out of the installed-model list whichever of their files is on disk.
	const role = catalogRoleOf(filename)
	return role !== undefined && role !== 'asr'
}

/** Every transcription model in the folder, with truncated or corrupt ones flagged rather than hidden. */
export async function listInstalledModels(folder?: string): Promise<InstalledModel[]> {
	const modelsFolder = folder ?? (await getModelsFolder())
	const files = (await lsFiles(modelsFolder)).filter((entry) => isModelFile(entry.name) && !isAuxiliaryModelFile(entry.name))
	const checks = await checkModelFiles(files.map((file) => file.path))
	const byPath = new Map(checks.map((check) => [check.path, check]))
	return files.map((file) => ({ ...file, valid: byPath.get(file.path)?.valid ?? true, reason: byPath.get(file.path)?.reason ?? null }))
}

/**
 * Whether a file the app depends on is usable. Weights are validated against their magic bytes —
 * which now includes the diarization model, a GGUF since it moved off ONNX Runtime. Anything else
 * (the legacy ONNX embedding/segmentation pair, yt-dlp) has no magic, so existence is all we have.
 */
export async function isModelFileUsable(path: string) {
	if (!(await fsExt.exists(path))) return false
	if (!isModelFile(path)) return true
	const [check] = await checkModelFiles([path])
	return check?.valid ?? true
}

interface DownloadModelOptions {
	/** Overwrite exactly this file — used to replace a model that failed its integrity check. */
	replacePath?: string
	/** Human label in the shared progress toast; defaults to the file name from the URL. */
	displayName?: string
}

export async function downloadModel(source: string | ModelDownload, options: DownloadModelOptions = {}) {
	const { url, ...integrity }: ModelDownload = typeof source === 'string' ? { url: source } : source
	const modelPath = options.replacePath ?? (await resolveDownloadPath(url))
	beginDownload(url, options.displayName ?? downloadName(url))
	try {
		const result = await invoke<DownloadModelResult>('download_model', { url, path: modelPath, integrity: toIntegrity(integrity) })
		return result.status === 'completed' ? result.path : null
	} finally {
		endDownload(url)
	}
}

/** Remove a downloaded model file from disk; the Rust side refuses anything that is not model weights. */
export async function deleteModelFile(path: string) {
	await invoke<void>('delete_model_file', { path })
}

function toIntegrity(integrity: ModelIntegrity): ModelIntegrity | undefined {
	return integrity.size === undefined && integrity.sha256 === undefined ? undefined : integrity
}

/**
 * Where a download should land. A name already taken by a healthy model gets a random suffix so the
 * two can coexist, but one taken by a corrupt file is reused: retrying a failed download must
 * replace the broken file instead of leaving it behind next to a second copy.
 */
async function resolveDownloadPath(url: string) {
	let filename = await getFilenameFromUrl(url)
	if (!isModelFile(filename)) {
		filename = 'ggml-model.bin'
	}
	const modelsFolder = await getModelsFolder()
	const modelPath = await pathExt.join(modelsFolder, filename)
	if (!(await fsExt.exists(modelPath)) || !(await isModelFileUsable(modelPath))) {
		return modelPath
	}
	return pathExt.join(modelsFolder, randomString(8, 'ggml-model_', `.${getModelExtension(filename) ?? 'bin'}`))
}

export function isModelFile(filename: string) {
	return getModelExtension(filename) !== null
}

export interface ModelCapabilities {
	engine: 'whisper' | 'nemotron' | 'parakeet' | 'gigaam' | string
	requires_vad: boolean
	languages: string[]
	language_detection: boolean
	streaming: boolean
	translation: boolean
	timestamps: boolean
	text_prompts: boolean
	/** Upper bound per model input for long recordings; null means the engine owns its own long-form path. */
	max_input_seconds?: number | null
	/** Stable-timestamp correction. Missing means unknown: keep the control, the model may support it. */
	stable_timestamps?: boolean | null
	/** The Whisper-style decoding knobs. Missing means unknown: keep the controls. */
	decoding_options?: boolean | null
	/** Support roles the model serves besides transcription: `vad`, `diarize`, `embedding`. */
	roles?: string[] | null
}

/** Whether stable-timestamp correction is unavailable. Derived from the capability flag alone,
 * so a future engine reporting `stable_timestamps: true` gets the toggle without code changes. */
export function hidesStableTimestamps(capabilities: ModelCapabilities | null | undefined) {
	return capabilities?.stable_timestamps === false
}

/** Whether the Whisper-style decoding options page is unavailable, from the capability flag alone. */
export function hidesDecodingOptions(capabilities: ModelCapabilities | null | undefined) {
	return capabilities?.decoding_options === false
}

export type ModelLimitation = { kind: 'language'; language: string } | { kind: 'streaming' } | { kind: 'translation' } | { kind: 'prompts' }

/**
 * Which limitations of a model are worth naming in the UI. Derived from capability flags
 * alone — never from the engine name — so two models with equal capabilities read alike.
 */
export function modelLimitations(capabilities: ModelCapabilities | null | undefined): ModelLimitation[] {
	if (!capabilities) return []
	const limitations: ModelLimitation[] = []
	if (capabilities.languages.length === 1 && !capabilities.language_detection) {
		limitations.push({ kind: 'language', language: capabilities.languages[0] })
	}
	if (!capabilities.streaming) limitations.push({ kind: 'streaming' })
	if (!capabilities.translation) limitations.push({ kind: 'translation' })
	if (!capabilities.text_prompts) limitations.push({ kind: 'prompts' })
	return limitations
}

/** A model with no metadata yet is not known to require VAD. */
export function requiresVad(capabilities: ModelCapabilities | null | undefined) {
	return capabilities?.requires_vad === true
}

/**
 * Pick the language a model can actually run. GigaAM, for example, reports only `["ru"]` and
 * `language_detection: false`, so any stale `auto` or English choice becomes Russian.
 */
export function resolveModelLanguage(capabilities: ModelCapabilities | null | undefined, current: string) {
	if (!capabilities) return current
	const supported = current === 'auto' ? capabilities.language_detection : capabilities.languages.includes(current)
	if (supported) return current
	return capabilities.language_detection ? 'auto' : (capabilities.languages[0] ?? current)
}

export interface ModelMetadata {
	format: string
	capabilities: ModelCapabilities
}

/** The subset of transcribe options that only some engines honour. */
interface EngineSpecificOptions {
	init_prompt?: string
	translate?: boolean
	word_timestamps?: boolean
	temperature?: number
	max_text_ctx?: number
}

/** Decoding knobs the server only reads for models that report `decoding_options`. */
const WHISPER_ONLY_OPTIONS = ['word_timestamps', 'temperature', 'max_text_ctx'] as const satisfies readonly (keyof EngineSpecificOptions)[]

/**
 * Drop the Whisper-only options a model cannot use instead of letting server reject the run.
 * A prompt written for Turbo stays saved in settings, so switching to GigaAM, Parakeet, or
 * Nemotron and back needs no retyping. Unknown capabilities (no metadata yet) leave the options
 * alone, because the model may still turn out to be Whisper.
 */
export function withoutUnsupportedOptions<T extends EngineSpecificOptions>(options: T, capabilities: ModelCapabilities | null | undefined): T {
	if (!capabilities) return options
	const next = { ...options }
	if (!capabilities.text_prompts) delete next.init_prompt
	if (!capabilities.translation) delete next.translate
	if (hidesDecodingOptions(capabilities)) {
		for (const key of WHISPER_ONLY_OPTIONS) delete next[key]
	}
	return next
}

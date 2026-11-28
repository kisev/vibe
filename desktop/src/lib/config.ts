export const aboutURL = 'https://kisev.github.io/vibe/'
export const repoURL = 'https://github.com/kisev/vibe'
/** The original project this fork continues, credited in Settings → General. */
export const upstreamURL = 'https://github.com/thewh1teagle/vibe'
/** The original author's profile. */
export const upstreamAuthorURL = 'https://github.com/thewh1teagle'
/**
 * The upstream project's support page: the fork keeps the donation entry point pointed at the
 * original author, so support for Vibe is not diverted by the fork. The `?action=` form opens
 * the site's support dialog rather than a plain page.
 */
export const supportVibeURL = 'https://thewh1teagle.github.io/vibe/?action=support-vibe'
export const modelsDocURL = 'https://kisev.github.io/vibe/docs#models'
/**
 * Release notes. A stable version opens its own entry; the dev alias, `unreleased`,
 * and any version carrying the `-dev.` marker open the permanent dev alias, because
 * dev releases are swept. No version opens the whole list — the page falls back to
 * English for a release this locale has not translated.
 */
const changelogBaseURL = 'https://kisev.github.io/vibe/changelog'

export const changelogURL = (version?: string) => {
	if (!version) return changelogBaseURL
	const wanted = version.replace(/^v/, '')
	if (wanted === 'dev' || wanted === 'unreleased' || wanted.includes('-dev.')) return `${changelogBaseURL}/dev`
	return `${changelogBaseURL}/${version}`
}
export const privacyPolicyURL = 'https://kisev.github.io/vibe/?action=open-privacy-policy'
export const storeFilename = 'app_config.json'

/** What the catalog knows about a finished download, beyond the bytes themselves. */
export interface ModelIntegrity {
	/** Exact size in bytes of the published artifact. */
	size?: number
	/** Lowercase hex SHA-256 of the published artifact. */
	sha256?: string
}

/** One downloadable model. Only catalog entries carry integrity metadata — a URL the user pastes
 * into settings or opens with `vibe://download/?url=` never does, and falls back to the size and
 * magic-byte checks the backend runs on every download. */
export interface ModelDownload extends ModelIntegrity {
	url: string
}

// Every URL comes from the bundled model catalog with its pinned revision and
// real size + SHA-256, so magic setup downloads exactly the verified artifact
// the settings catalog offers — no floating `main` links, no legacy .bin files
// the unified engine refuses to load.
export const modelUrls: Record<'default' | 'hebrew', ModelDownload[]> = {
	default: [
		{
			url: 'https://huggingface.co/handy-computer/whisper-large-v3-turbo-gguf/resolve/5eaf945c7978e564bae5b28a5b1639dd93c2bfb1/whisper-large-v3-turbo-Q8_0.gguf',
			size: 886381760,
			sha256: 'b2e30cc286bc9f3aba4db9099fc7403543497c05ce7100d0d83091ddfd25a183',
		},
	],
	hebrew: [
		{
			url: 'https://huggingface.co/vibe-app/parakeet-tdt-0.6b-v3-he-gguf/resolve/740e0ca8957f142803b4a2d534d47eb1b4f75c9d/parakeet-tdt-0.6b-v3-he-q8_0.gguf',
			size: 758224288,
			sha256: '37a6787344617fd7402397cd7ec4dd4f4bda779cb3112ac571e7b3329194e8dd',
		},
	],
}

/**
 * GigaAM v3 (Russian). Published by handy-computer rather than the vibe-app org, so the catalog
 * links straight at Hugging Face. The other v3 variants in the same org — `rnnt`, `ctc`, and
 * `e2e-ctc` — use the same filename pattern.
 */
export const gigaamModelFilename = 'gigaam-v3-e2e-rnnt-Q8_0.gguf'
export const gigaamModelUrl =
	'https://huggingface.co/handy-computer/gigaam-v3-e2e-rnnt-gguf/resolve/f719d70812344f4d0fb8c11c0887b190501a7465/gigaam-v3-e2e-rnnt-Q8_0.gguf'

export const embeddingModelFilename = 'wespeaker_en_voxceleb_CAM++.onnx'
export const segmentModelFilename = 'segmentation-3.0.onnx'

/**
 * Diarization runs NVIDIA Nemotron-3-Diarization (up to 8 speakers) on ggml, a GGUF exported from
 * the HF safetensors by `server/crates/nemotron-diarize-rs/scripts/export.py --dtype q8_0`.
 * Q8_0 matches F32 segments on our checks at a quarter of the size.
 *
 * Mirrored into the vibe-app org from `nvidia/Nemotron-3-Diarization` (OpenMDW 1.1).
 *
 * Anyone upgrading still has the superseded artifacts sitting in their models folder. The gate
 * finds the new file missing and offers the download; the startup migration removes the
 * superseded files after the replacement downloads, so the folder does not carry the dead weight.
 */
export const diarizeModelFilename = 'nemotron-3-diarization-Q8_0.gguf'

/** Voice memory defaults: the shipped embedding model and the two naming thresholds. */
export const defaultEmbeddingModelId = 'nvidia-titanet-large'
/**
 * Catalog id of the diarization model a fresh or migrated install selects. It is the
 * Nemotron entry, whose Q8_0 file is exactly `diarizeModelFilename` — so an install
 * that used the fixed constant before keeps the same file after the upgrade.
 */
export const defaultDiarizationModelId = 'nemotron-3-diarization'
export const defaultAutoNameAt = 75
export const defaultAskAt = 50
export const diarizeModelUrl =
	'https://huggingface.co/vibe-app/nemotron-3-diarization-gguf/resolve/d14499eb418d31d9a6d02f585705d4787f42243d/nemotron-3-diarization-Q8_0.gguf'
/** Superseded diarization artifacts the migration cleans up once the replacement above downloads.
 * Listed here also keeps the old GGUFs from showing up as transcription models meanwhile. */
export const legacyDiarizationFilenames = [
	'diar_streaming_sortformer_4spk-v2.q8_0.gguf',
	'diar_streaming_sortformer_4spk-v2.1.onnx',
	// Sortformer v2.1 Q8_0 is a supported catalog choice now, not a leftover: it must stay
	// on disk when the sweep runs, or selecting it would delete the file it just selected.
	'wespeaker_en_voxceleb_CAM++.onnx',
	'segmentation-3.0.onnx',
]
export const diarizeModelIntegrity: ModelIntegrity = {
	size: 108541632,
	sha256: 'a25f026847d765c8661fd5095c73a0e5f20d310dcb8249c654e3828592a2fc73',
}
export const vadModelFilename = 'ggml-silero-v6.2.0.bin'
export const vadModelUrl = 'https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v6.2.0.bin'

/**
 * The yt-dlp version used when GitHub cannot be reached and nothing was ever installed.
 * The single home of the literal: the mock-tauri `get_latest_ytdlp_version` handler and
 * the download fallback import it, so a bump cannot leave a stale copy behind.
 */
export const FALLBACK_YTDLP_VERSION = '2026.11.23'

export const ytDlpAssetNames: Record<string, string> = {
	'windows-x86_64': 'yt-dlp.exe',
	'windows-aarch64': 'yt-dlp_arm64.exe',
	'linux-x86_64': 'yt-dlp_linux',
	'linux-aarch64': 'yt-dlp_linux_aarch64',
	'macos-x86_64': 'yt-dlp_macos',
	'macos-aarch64': 'yt-dlp_macos',
}

export function ytDlpDownloadUrl(version: string, key: string): string {
	return `https://github.com/yt-dlp/yt-dlp/releases/download/${version}/${ytDlpAssetNames[key]}`
}

export const videoExtensions = ['mp4', 'mkv', 'avi', 'mov', 'wmv', 'webm', 'mxf']
export const audioExtensions = ['mp3', 'wav', 'aac', 'flac', 'oga', 'ogg', 'opic', 'opus', 'm4a', 'm4b', 'wma']

/** Meeting video defaults: the software encoder at source size and CRF 28. */
export const DEFAULT_VIDEO_CODEC = 'libx264'
export const DEFAULT_VIDEO_CRF = 28
export const DEFAULT_VIDEO_BITRATE_KBPS = 6_000
export const DEFAULT_VIDEO_FRAME_RATE = 30
export type VideoResolution = 'source' | '1080p' | '720p'
export const DEFAULT_VIDEO_RESOLUTION: VideoResolution = 'source'
export const VIDEO_RESOLUTIONS: VideoResolution[] = ['source', '1080p', '720p']
export const VIDEO_FRAME_RATES = [15, 30, 60] as const
export const themes = ['light', 'dark']
export const defaultAutoSummarizeOnFinish = false

/**
 * Default dictation shortcut: Option+Space on macOS, Ctrl+Space elsewhere. Resolved on call rather
 * than at module scope: reading the platform at import time makes this file unimportable outside a
 * webview (and untestable).
 */
export function getDefaultHotkeyShortcut() {
	const isMac = navigator.platform.toUpperCase().includes('MAC')
	return isMac ? 'Alt+Space' : 'Ctrl+Space'
}

/** Global recording uses one portable accelerator on every desktop platform. */
export function getDefaultRecordingShortcut() {
	return 'CmdOrCtrl+Shift+R'
}

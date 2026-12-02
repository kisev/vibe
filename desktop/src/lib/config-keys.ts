/**
 * Every setting Vibe persists, as one flat, human-readable key.
 *
 * The values are the field names inside `app_config.json`: the file is meant to be read and edited
 * by hand (and by agents), so the names describe the setting rather than the code that reads it.
 * Never rename a released key without adding a migration — see `lib/migrations`.
 */
export const CONFIG_KEYS = {
	// General
	displayLanguage: 'general.displayLanguage',
	theme: 'general.theme',
	firstRun: 'general.firstRun',
	skippedSetup: 'general.skippedSetup',
	closeToTray: 'general.closeToTray',
	preventSleep: 'general.preventSleep',
	/** `stable`, `beta` or `dev`: which website channel file the updater follows. */
	updateChannel: 'general.updateChannel',

	// Model
	modelPath: 'model.path',
	modelDisplayNames: 'model.displayNames',
	gpuDevice: 'model.gpuDevice',
	noGpu: 'model.noGpu',
	/** Models that ran out of GPU memory here, loaded on the CPU from then on. */
	gpuOutOfMemoryModels: 'model.gpuOutOfMemoryModels',
	unloadTimeoutMinutes: 'model.unloadTimeoutMinutes',
	// Which build of the engine's CPU backend to run: auto, avx2, or baseline. Read by Rust at spawn.
	cpuVariant: 'server.cpuVariant',
	modelPromptDismissed: 'model.downloadPromptDismissed',

	// Transcription
	modelOptions: 'transcription.modelOptions',
	ffmpegOptions: 'transcription.ffmpegOptions',
	advancedOptions: 'transcription.advancedOptions',
	recentLanguages: 'transcription.recentLanguages',
	diarizeEnabled: 'transcription.recognizeSpeakers',
	/** Catalog id of the active diarization model. The default is the Nemotron entry, whose
	 * Q8_0 file is the fixed `diarizeModelFilename` older builds always used. */
	diarizationModelId: 'transcription.diarizationModelId',
	/** Catalog id of the active voice-activity detector; the default is the Nemotron entry. */
	vadModelId: 'transcription.vadModelId',
	// Speaker memory: local voice profiles matched on every diarized transcript.
	voiceMemoryEnabled: 'speakers.voiceMemoryEnabled',
	embeddingModelId: 'speakers.embeddingModelId',
	autoNameAt: 'speakers.autoNameAt',
	askAt: 'speakers.askAt',
	stableTimestampsEnabled: 'transcription.stableTimestamps',
	soundOnFinish: 'transcription.soundOnFinish',
	focusOnFinish: 'transcription.focusOnFinish',
	saveTranscripts: 'transcription.saveTranscripts',
	projectsPath: 'transcription.projectsPath',
	/** Export every finished transcript automatically: formats, destination, replace rule. */
	autoExport: 'transcription.autoExport',
	/** Upper bound per model input for long recordings; null = the engine maximum. */
	chunkSeconds: 'transcription.chunkSeconds',

	// Recording
	/** Legacy enumeration-index ids; kept only so old stored values can be ignored. */
	inputDeviceId: 'recording.inputDeviceId',
	outputDeviceId: 'recording.outputDeviceId',
	/** Selections by stable device name, plus the user's hidden-device lists per direction. */
	inputDeviceName: 'recording.inputDeviceName',
	outputDeviceName: 'recording.outputDeviceName',
	/** Multi-device selections: the current shape, migrated from the single-name keys above. */
	inputDeviceNames: 'recording.inputDeviceNames',
	outputDeviceNames: 'recording.outputDeviceNames',
	hiddenInputDevices: 'recording.hiddenInputDevices',
	hiddenOutputDevices: 'recording.hiddenOutputDevices',
	recordingShortcutEnabled: 'recording.shortcutEnabled',
	recordingShortcut: 'recording.shortcut',
	meetingDetectionEnabled: 'recording.meetingDetectionEnabled',
	/** Seconds a supported app must keep the microphone before the prompt appears; 10 by default. */
	meetingPromptDelaySeconds: 'recording.meetingPromptDelaySeconds',
	/** Minutes of uninterrupted silence before Vibe brings itself forward; 5 by default. */
	longSilenceMinutes: 'recording.longSilenceMinutes',
	autoTranscribeAfterRecording: 'recording.autoTranscribeAfterRecording',

	// Meeting video recording from the browser chrome
	/** `libx264` or one of the hardware encoders the machine supports. */
	videoCodec: 'recording.videoCodec',
	/** Constant-rate factor for the software encoder. */
	videoCrf: 'recording.videoCrf',
	/** Target bitrate in kbps for a hardware encoder. */
	videoBitrate: 'recording.videoBitrate',
	/** `source`, `1080p` or `720p`. */
	videoResolution: 'recording.videoResolution',
	/** 15, 30 or 60. */
	videoFrameRate: 'recording.videoFrameRate',

	// Reading the transcript
	textAreaDirection: 'transcript.textDirection',
	textSize: 'transcript.textSize',
	showTimestamps: 'transcript.showTimestamps',
	showSpeakers: 'transcript.showSpeakers',
	exportOptions: 'transcript.exportOptions',
	textFormatTranscript: 'transcript.exportFormat',
	textFormatSummary: 'transcript.summaryExportFormat',
	transcriptTab: 'transcript.tab',

	// Playback
	playbackRate: 'player.playbackRate',

	// Global dictation
	hotkeyEnabled: 'dictation.enabled',
	hotkeyShortcut: 'dictation.shortcut',
	hotkeyOutputMode: 'dictation.outputMode',
	hotkeyActivationMode: 'dictation.activationMode',
	hotkeyNormalizeOutput: 'dictation.normalizeOutput',

	// AI: one connection, one switch and prompt per task (summary, dictation clean-up).
	ai: 'ai',
	// Pre-3.2 shape, read once to migrate and then left alone.
	legacyLlmConfig: 'summarize.llm',
	legacyAutoSummarizeOnFinish: 'summarize.autoOnFinish',

	// Local API. The intent is the user setting the Agents switch reads; the base URL is written
	// by the app while a shared process runs so agents can find the per-run port, and removed on
	// stop and on exit. `api.enabled` is read and written only from Rust (`cmd/config.rs`); the
	// frontend reads it back through the `api_server_enabled` command.
	apiEnabled: 'api.enabled',
	apiBaseUrl: 'api.baseUrl',

	// Tools
	ytDlpVersion: 'tools.ytDlpVersion',
	shouldCheckYtDlpVersion: 'tools.checkYtDlpUpdates',
	/** Epoch ms of the last GitHub release lookup, so the check runs weekly instead of every launch. */
	ytDlpLastUpdateCheck: 'tools.ytDlpLastUpdateCheck',
	/** The newest version the user said "later" to — never offered again, only something newer is. */
	ytDlpDeclinedVersion: 'tools.ytDlpDeclinedVersion',

	// UI state that is remembered but not really a setting
	homeTab: 'ui.homeTab',
} as const

export type ConfigKey = (typeof CONFIG_KEYS)[keyof typeof CONFIG_KEYS]

/**
 * Where each setting used to live in `localStorage`. Used once, by the migration that moves an
 * existing install into the config file; new code only ever uses `CONFIG_KEYS`.
 */
export const LEGACY_LOCAL_STORAGE_KEYS: Record<string, ConfigKey> = {
	prefs_display_language: CONFIG_KEYS.displayLanguage,
	prefs_theme: CONFIG_KEYS.theme,
	prefs_first_localstorage_read: CONFIG_KEYS.firstRun,
	prefs_skipped_setup: CONFIG_KEYS.skippedSetup,
	prefs_model_path: CONFIG_KEYS.modelPath,
	prefs_model_display_names: CONFIG_KEYS.modelDisplayNames,
	prefs_gpu_device: CONFIG_KEYS.gpuDevice,
	prefs_no_gpu: CONFIG_KEYS.noGpu,
	prefs_unload_timeout_minutes: CONFIG_KEYS.unloadTimeoutMinutes,
	'vibe:model-download-prompt-dismissed': CONFIG_KEYS.modelPromptDismissed,
	prefs_modal_args: CONFIG_KEYS.modelOptions,
	prefs_ffmpeg_options: CONFIG_KEYS.ffmpegOptions,
	prefs_advanced_transcribe_options: CONFIG_KEYS.advancedOptions,
	prefs_recent_languages: CONFIG_KEYS.recentLanguages,
	prefs_diarize_enabled: CONFIG_KEYS.diarizeEnabled,
	prefs_stable_timestamps_enabled: CONFIG_KEYS.stableTimestampsEnabled,
	prefs_sound_on_finish: CONFIG_KEYS.soundOnFinish,
	prefs_focus_on_finish: CONFIG_KEYS.focusOnFinish,
	prefs_save_transcripts: CONFIG_KEYS.saveTranscripts,
	prefs_input_device_id: CONFIG_KEYS.inputDeviceId,
	prefs_output_device_id: CONFIG_KEYS.outputDeviceId,
	prefs_textarea_direction: CONFIG_KEYS.textAreaDirection,
	prefs_transcript_text_size: CONFIG_KEYS.textSize,
	prefs_transcript_show_timestamps: CONFIG_KEYS.showTimestamps,
	prefs_transcript_show_speakers: CONFIG_KEYS.showSpeakers,
	prefs_text_format_transcript: CONFIG_KEYS.textFormatTranscript,
	prefs_text_format_summary: CONFIG_KEYS.textFormatSummary,
	prefs_transcript_tab: CONFIG_KEYS.transcriptTab,
	prefs_hotkey_enabled: CONFIG_KEYS.hotkeyEnabled,
	prefs_hotkey_shortcut: CONFIG_KEYS.hotkeyShortcut,
	prefs_hotkey_output_mode: CONFIG_KEYS.hotkeyOutputMode,
	prefs_hotkey_activation_mode: CONFIG_KEYS.hotkeyActivationMode,
	prefs_hotkey_normalize_output: CONFIG_KEYS.hotkeyNormalizeOutput,
	prefs_llm_config: CONFIG_KEYS.legacyLlmConfig,
	prefs_ytdlp_version: CONFIG_KEYS.ytDlpVersion,
	prefs_should_check_ytdlp_version: CONFIG_KEYS.shouldCheckYtDlpVersion,
	prefs_home_tab: CONFIG_KEYS.homeTab,
}

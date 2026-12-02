import { ReactNode, SetStateAction, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import * as config from '~/lib/config'
import { DEFAULT_AUTO_EXPORT, type AutoExportSettings } from '~/lib/auto-export'
import { CONFIG_KEYS } from '~/lib/config-keys'
import { KEEP_AWAKE, startKeepAwake, stopKeepAwake } from '~/lib/keep-awake'
import { usePersisted } from '~/lib/config-store'
import { runDiarizationMigration, sweepLegacyDiarizationFiles } from '~/lib/diarization-migration'
import { TextFormat } from '~/components/format-select'
import { ModifyState } from '~/lib/types'
import { supportedLanguages } from '~/lib/i18n'
import { getLocale, getTextDirection, setLocale } from '~/paraglide/runtime.js'
import { m } from '~/paraglide/messages.js'
import { DEFAULT_AI, aiSettingsNeedMigration, migrateLegacy, normalizeAiSettings, type AiSettings } from '~/lib/ai'
import { readConfig } from '~/lib/config-store'
import { message } from '@tauri-apps/plugin-dialog'
import { invoke } from '@tauri-apps/api/core'
import { toast } from 'sonner'
import { resolveModelLanguage, type ModelMetadata } from '~/lib/model'

/** Which build of the engine's CPU backend to run; `auto` lets CPUID decide. */
export type CpuVariant = 'auto' | 'avx2' | 'baseline'

type Direction = 'ltr' | 'rtl'
export type HomeTab = 'record' | 'file' | 'link'

/** What the export dialog remembers between openings. Direction is deliberately not here: it is a
 * one-off override that starts from the transcript's own direction each time. */
export interface ExportOptions {
	format: TextFormat
	content: 'transcript' | 'summary' | 'both'
	/** Appearance of the exported file, kept apart from the app's own theme — a file gets printed. */
	theme: 'light' | 'dark'
	showTimestamps: boolean
	showSpeakers: boolean
}

export const DEFAULT_EXPORT_OPTIONS: ExportOptions = {
	format: 'pdf',
	content: 'transcript',
	theme: 'light',
	showTimestamps: false,
	showSpeakers: true,
}

export interface AdvancedTranscribeOptions {
	includeSubFolders: boolean
	skipIfExists: boolean
	saveNextToAudioFile: boolean
}

// Define the type of preference
export interface Preference {
	displayLanguage: string
	setDisplayLanguage: ModifyState<string>
	soundOnFinish: boolean
	setSoundOnFinish: ModifyState<boolean>
	focusOnFinish: boolean
	setFocusOnFinish: ModifyState<boolean>
	modelPath: string | null
	setModelPath: ModifyState<string | null>
	modelMetadata: ModelMetadata | null
	setModelMetadata: ModifyState<ModelMetadata | null>
	modelDisplayNames: Record<string, string>
	setModelDisplayNames: ModifyState<Record<string, string>>
	skippedSetup: boolean
	setSkippedSetup: ModifyState<boolean>
	closeToTray: boolean
	setCloseToTray: ModifyState<boolean>
	preventSleep: boolean
	setPreventSleep: ModifyState<boolean>
	textAreaDirection: Direction
	setTextAreaDirection: ModifyState<Direction>
	textFormatTranscript: TextFormat
	setTextFormatTranscript: ModifyState<TextFormat>
	textFormatSummary: TextFormat
	setTextFormatSummary: ModifyState<TextFormat>
	modelOptions: ModelOptions
	setModelOptions: ModifyState<ModelOptions>
	theme: 'light' | 'dark'
	setTheme: ModifyState<'light' | 'dark'>
	projectsPath: string | null
	setProjectsPath: ModifyState<string | null>
	setLanguageDirections: () => void
	homeTab: HomeTab
	setHomeTab: ModifyState<HomeTab>

	ai: AiSettings
	setAi: ModifyState<AiSettings>
	ffmpegOptions: FfmpegOptions
	setFfmpegOptions: ModifyState<FfmpegOptions>
	resetOptions: () => void
	enableSubtitlesPreset: () => void
	ytDlpVersion: string | null
	setYtDlpVersion: ModifyState<string | null>
	shouldCheckYtDlpVersion: boolean
	setShouldCheckYtDlpVersion: ModifyState<boolean>
	ytDlpLastUpdateCheck: number
	setYtDlpLastUpdateCheck: ModifyState<number>
	ytDlpDeclinedVersion: string | null
	setYtDlpDeclinedVersion: ModifyState<string | null>

	advancedTranscribeOptions: AdvancedTranscribeOptions
	setAdvancedTranscribeOptions: ModifyState<AdvancedTranscribeOptions>

	diarizeEnabled: boolean
	setDiarizeEnabled: ModifyState<boolean>
	/** Catalog id of the active diarization model. */
	diarizationModelId: string
	setDiarizationModelId: ModifyState<string>
	/** Catalog id of the active voice-activity detector. */
	vadModelId: string
	setVadModelId: ModifyState<string>
	/** Match diarized speakers against local voice profiles when the model is installed. */
	voiceMemoryEnabled: boolean
	setVoiceMemoryEnabled: ModifyState<boolean>
	/** Catalog id of the active speaker-embedding model. */
	embeddingModelId: string
	setEmbeddingModelId: ModifyState<string>
	/** At or above this confidence a matched name is applied automatically. */
	autoNameAt: number
	setAutoNameAt: ModifyState<number>
	/** At or above this confidence a matched name is offered for confirmation. */
	askAt: number
	setAskAt: ModifyState<number>
	stableTimestampsEnabled: boolean
	setStableTimestampsEnabled: ModifyState<boolean>
	/** Upper bound per model input for long recordings; null = the engine maximum. */
	chunkSeconds: number | null
	setChunkSeconds: ModifyState<number | null>

	/** Everything the export dialog remembers, kept together under one config key. */
	exportOptions: ExportOptions
	setExportOptions: ModifyState<ExportOptions>
	autoExport: AutoExportSettings
	setAutoExport: ModifyState<AutoExportSettings>

	gpuDevice: number | null
	setGpuDevice: ModifyState<number | null>
	/** Transcribe on the CPU even where a GPU is available. */
	noGpu: boolean
	setNoGpu: ModifyState<boolean>
	unloadTimeoutMinutes: number
	cpuVariant: CpuVariant
	setCpuVariant: ModifyState<CpuVariant>
	setUnloadTimeoutMinutes: ModifyState<number>

	recentLanguages: { code: string; ts: number }[]
	setRecentLanguages: ModifyState<{ code: string; ts: number }[]>

	/** Auto-save every finished transcription into the projects folder (powers the Recents sidebar). */
	saveTranscripts: boolean
	setSaveTranscripts: ModifyState<boolean>
	/** Offer to start recording when a supported meeting app begins using the microphone. */
	meetingDetectionEnabled: boolean
	setMeetingDetectionEnabled: ModifyState<boolean>
	autoTranscribeAfterRecording: boolean
	setAutoTranscribeAfterRecording: ModifyState<boolean>
}

// Create the context
const PreferenceContext = createContext<Preference | null>(null)

// Custom hook to use the preference context
export function usePreferenceProvider() {
	return useContext(PreferenceContext) as Preference
}

export interface FfmpegOptions {
	normalize_loudness: boolean
	custom_command: string | null
}

export interface ModelOptions {
	lang: string
	verbose: boolean
	n_threads?: number
	init_prompt?: string
	temperature?: number
	translate?: boolean
	max_text_ctx?: number
	word_timestamps?: boolean
}

const systemIsDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
const defaultDisplayLanguage = 'en-US'

export const DEFAULT_MODEL_OPTIONS: ModelOptions = {
	init_prompt: '',
	verbose: false,
	lang: 'en',
	n_threads: 4,
	temperature: 0.4,
	max_text_ctx: undefined,
	word_timestamps: false,
}

const defaultOptions = {
	soundOnFinish: true,
	focusOnFinish: true,
	modelPath: null,
	modelOptions: DEFAULT_MODEL_OPTIONS,
	ffmpegOptions: {
		// On by default: the app's own note says it buys accuracy, and a silent default is worse.
		normalize_loudness: true,
		custom_command: null,
	},
	ytDlpVersion: null,
	shouldCheckYtDlpVersion: true,
}

// Preference provider component
export function PreferenceProvider({ children }: { children: ReactNode }) {
	const previousLanguage = useRef(getLocale())
	const [language, setLanguage] = usePersisted(CONFIG_KEYS.displayLanguage, defaultDisplayLanguage)
	const [isFirstRun, setIsFirstRun] = usePersisted(CONFIG_KEYS.firstRun, true)

	const [modelPath, setModelPath] = usePersisted<string | null>(CONFIG_KEYS.modelPath, null)
	const [modelMetadata, setModelMetadata] = useState<ModelMetadata | null>(null)
	const [modelDisplayNames, setModelDisplayNames] = usePersisted<Record<string, string>>(CONFIG_KEYS.modelDisplayNames, {})
	const [skippedSetup, setSkippedSetup] = usePersisted<boolean>(CONFIG_KEYS.skippedSetup, false)
	// Opt-in: a tray icon nobody asked for is clutter, and quitting from the X is what people expect.
	const [closeToTray, setCloseToTray] = usePersisted<boolean>(CONFIG_KEYS.closeToTray, false)
	// Off by default: holding a laptop awake around the clock is not something to opt someone into.
	const [preventSleep, setPreventSleep] = usePersisted<boolean>(CONFIG_KEYS.preventSleep, false)
	const [textAreaDirection, setTextAreaDirection] = usePersisted<Direction>(CONFIG_KEYS.textAreaDirection, 'ltr')
	const [textFormatTranscript, setTextFormatTranscript] = usePersisted<TextFormat>(CONFIG_KEYS.textFormatTranscript, 'pdf')
	const [textFormatSummary, setTextFormatSummary] = usePersisted<TextFormat>(CONFIG_KEYS.textFormatSummary, 'md')
	const isMounted = useRef<boolean>(false)
	const [theme, setTheme] = usePersisted<'dark' | 'light'>(CONFIG_KEYS.theme, systemIsDark ? 'dark' : 'light')
	const [homeTab, setHomeTab] = usePersisted<HomeTab>(CONFIG_KEYS.homeTab, 'file')

	const [soundOnFinish, setSoundOnFinish] = usePersisted(CONFIG_KEYS.soundOnFinish, defaultOptions.soundOnFinish)
	const [focusOnFinish, setFocusOnFinish] = usePersisted(CONFIG_KEYS.focusOnFinish, defaultOptions.focusOnFinish)
	const [modelOptions, setModelOptions] = usePersisted<ModelOptions>(CONFIG_KEYS.modelOptions, defaultOptions.modelOptions)
	const [ffmpegOptions, setFfmpegOptions] = usePersisted<FfmpegOptions>(CONFIG_KEYS.ffmpegOptions, defaultOptions.ffmpegOptions)
	const [projectsPath, setProjectsPath] = usePersisted<string | null>(CONFIG_KEYS.projectsPath, null)
	const [autoExport, setAutoExport] = usePersisted<AutoExportSettings>(CONFIG_KEYS.autoExport, DEFAULT_AUTO_EXPORT)
	// The pre-3.2 `summarize.llm` object is read once when `ai` is missing, so nobody loses a key or a prompt.
	const [storedAi, setAi] = usePersisted<AiSettings>(
		CONFIG_KEYS.ai,
		useMemo(
			() =>
				migrateLegacy(
					readConfig(CONFIG_KEYS.legacyLlmConfig, null),
					readConfig(CONFIG_KEYS.legacyAutoSummarizeOnFinish, config.defaultAutoSummarizeOnFinish),
				),
			[],
		),
	)
	// Older builds wrote `ai` without the assistant block; fill it in once here so every reader
	// sees a complete object and a persisted edit still starts from the file's real values.
	const ai = useMemo(() => normalizeAiSettings(storedAi), [storedAi])
	const aiMigrationDone = useRef(false)
	useEffect(() => {
		// Once, at boot: write the migrated shape back, so a removed provider's fields do not
		// survive in the file and a remote endpoint cannot be restored by an older build.
		if (aiMigrationDone.current) return
		aiMigrationDone.current = true
		const stored = readConfig<unknown>(CONFIG_KEYS.ai, null)
		if (stored === null) {
			if (readConfig(CONFIG_KEYS.legacyLlmConfig, null) !== null) setAi(ai)
			return
		}
		if (aiSettingsNeedMigration(stored)) setAi(ai)
	}, [ai, setAi])
	// A migrated remote provider is off, but the person still needs to know why it stopped working.
	const aiNoticeShown = useRef(false)
	useEffect(() => {
		if (aiNoticeShown.current || ai.notice !== 'remote-provider-removed') return
		aiNoticeShown.current = true
		toast.warning(m.aiProviderRemoved(), { position: 'bottom-center', duration: 8000 })
		// A migration is a one-time event: clearing the notice keeps it out of Settings forever.
		setAi({ ...ai, notice: null })
	}, [ai, setAi])
	const [ytDlpVersion, setYtDlpVersion] = usePersisted<string | null>(CONFIG_KEYS.ytDlpVersion, null)
	const [shouldCheckYtDlpVersion, setShouldCheckYtDlpVersion] = usePersisted<boolean>(CONFIG_KEYS.shouldCheckYtDlpVersion, true)
	const [ytDlpLastUpdateCheck, setYtDlpLastUpdateCheck] = usePersisted<number>(CONFIG_KEYS.ytDlpLastUpdateCheck, 0)
	const [ytDlpDeclinedVersion, setYtDlpDeclinedVersion] = usePersisted<string | null>(CONFIG_KEYS.ytDlpDeclinedVersion, null)
	const [advancedTranscribeOptions, setAdvancedTranscribeOptions] = usePersisted<AdvancedTranscribeOptions>(CONFIG_KEYS.advancedOptions, {
		includeSubFolders: false,
		saveNextToAudioFile: true,
		skipIfExists: true,
	})

	const [recentLanguages, setRecentLanguages] = usePersisted<{ code: string; ts: number }[]>(CONFIG_KEYS.recentLanguages, [])
	// On by default. The migration below only revalidates a preference the user persisted, so a
	// fresh install keeps the flag on without downloading anything; until the switch is toggled,
	// buildSharedOptions drops the missing model and transcribes without speakers.
	const [diarizeEnabled, setDiarizeEnabled] = usePersisted<boolean>(CONFIG_KEYS.diarizeEnabled, true)
	// The default entry publishes the same Q8_0 file the app used before this became a choice,
	// so an existing install keeps its downloaded model without a migration write.
	const [diarizationModelId, setDiarizationModelId] = usePersisted<string>(CONFIG_KEYS.diarizationModelId, config.defaultDiarizationModelId)
	// The VAD is a choice like the diarization model: Nemotron-3 by default, the same file.
	const [vadModelId, setVadModelId] = usePersisted<string>(CONFIG_KEYS.vadModelId, config.defaultVadModelId)
	const [stableTimestampsEnabled, setStableTimestampsEnabled] = usePersisted<boolean>(CONFIG_KEYS.stableTimestampsEnabled, false)
	// Voice memory follows the same rule as diarization: on by default, but the
	// model has to be on disk before a request carries it.
	const [voiceMemoryEnabled, setVoiceMemoryEnabled] = usePersisted<boolean>(CONFIG_KEYS.voiceMemoryEnabled, true)
	const [embeddingModelId, setEmbeddingModelId] = usePersisted<string>(CONFIG_KEYS.embeddingModelId, config.defaultEmbeddingModelId)
	const [autoNameAt, setAutoNameAt] = usePersisted<number>(CONFIG_KEYS.autoNameAt, config.defaultAutoNameAt)
	const [askAt, setAskAt] = usePersisted<number>(CONFIG_KEYS.askAt, config.defaultAskAt)
	// Once per session: the diarization model changed format with the unified
	// engine, so a persisted toggle can point at a file that is no longer
	// downloaded — revalidate it before the first transcription, not after.
	const diarizationMigrationDone = useRef(false)
	// Whether the superseded artifacts were already swept. Separate from the migration above:
	// the sweep does not depend on the preference, so it must run even when there is no
	// persisted toggle to revalidate.
	const diarizationSweepDone = useRef(false)
	// Only a preference the user actually persisted is revalidated: the default is on, and
	// prompting every fresh install to migrate would be a dialog nobody asked for.
	const persistedDiarize = readConfig<boolean | null>(CONFIG_KEYS.diarizeEnabled, null)
	useEffect(() => {
		if (!diarizationSweepDone.current) {
			diarizationSweepDone.current = true
			// With the current model in place no replacement download ever runs, so the leftovers
			// would stay forever. Best effort: a failed sweep must not disturb startup.
			void sweepLegacyDiarizationFiles(diarizationModelId).catch((error) => {
				console.error('failed to sweep superseded diarization artifacts:', error)
			})
		}
		if (diarizationMigrationDone.current || !diarizeEnabled || persistedDiarize !== true) return
		diarizationMigrationDone.current = true
		void runDiarizationMigration(diarizeEnabled, diarizationModelId, () => setDiarizeEnabled(false)).catch((error) => {
			// A revalidation that throws would otherwise leave the switch on with no model behind
			// it; turn it off the same way a declined download does.
			console.error('failed to migrate the diarization preference:', error)
			setDiarizeEnabled(false)
		})
	}, [diarizeEnabled, setDiarizeEnabled, persistedDiarize, diarizationModelId])
	const [chunkSeconds, setChunkSeconds] = usePersisted<number | null>(CONFIG_KEYS.chunkSeconds, null)
	const [storedExportOptions, setStoredExportOptions] = usePersisted<Partial<ExportOptions>>(CONFIG_KEYS.exportOptions, DEFAULT_EXPORT_OPTIONS)
	// One key holding several settings can be half-written by an older build or a hand-edited
	// config, and a missing field would reach the exporter as `undefined`. Defaults fill the gaps,
	// on the way in and on the way back out.
	const exportOptions = useMemo<ExportOptions>(() => ({ ...DEFAULT_EXPORT_OPTIONS, ...storedExportOptions }), [storedExportOptions])
	const setExportOptions: ModifyState<ExportOptions> = useCallback(
		(value) => {
			setStoredExportOptions((previous) => {
				const current = { ...DEFAULT_EXPORT_OPTIONS, ...previous }
				return typeof value === 'function' ? (value as (state: ExportOptions) => ExportOptions)(current) : value
			})
		},
		[setStoredExportOptions],
	)
	const [gpuDevice, setGpuDevice] = usePersisted<number | null>(CONFIG_KEYS.gpuDevice, null)
	const [noGpu, setNoGpu] = usePersisted<boolean>(CONFIG_KEYS.noGpu, false)
	const [unloadTimeoutMinutes, setUnloadTimeoutMinutes] = usePersisted<number>(CONFIG_KEYS.unloadTimeoutMinutes, 5)
	const [cpuVariant, setCpuVariant] = usePersisted<CpuVariant>(CONFIG_KEYS.cpuVariant, 'auto')
	const [saveTranscripts, setSaveTranscripts] = usePersisted<boolean>(CONFIG_KEYS.saveTranscripts, true)
	const [meetingDetectionEnabled, setMeetingDetectionEnabled] = usePersisted<boolean>(CONFIG_KEYS.meetingDetectionEnabled, false)
	const [autoTranscribeAfterRecording, setAutoTranscribeAfterRecording] = usePersisted<boolean>(CONFIG_KEYS.autoTranscribeAfterRecording, false)

	/**
	 * The background hold: idle only, never the display. It exists so the app stays
	 * reachable while it sits in the tray — most of all for phone handoff, where the
	 * machine sleeping takes the endpoint down and the phone finds nothing to talk to.
	 * Keeping the screen lit for that would be plainly wrong.
	 */
	useEffect(() => {
		if (!preventSleep) {
			stopKeepAwake(KEEP_AWAKE.background)
			return
		}
		startKeepAwake(KEEP_AWAKE.background, { idle: true })
		return () => {
			stopKeepAwake(KEEP_AWAKE.background)
		}
	}, [preventSleep])

	useEffect(() => {
		if (!modelPath) {
			setModelMetadata(null)
			return
		}
		invoke<ModelMetadata>('get_model_metadata', { modelPath })
			.then(setModelMetadata)
			.catch((error) => {
				console.error('failed to read model metadata:', error)
				setModelMetadata(null)
			})
	}, [modelPath])

	// A model can only run the languages it reports. This catches the persisted choice after a
	// restart, and the stale `auto` or English left behind when switching to GigaAM.
	useEffect(() => {
		if (!modelMetadata) return
		setModelOptions((previous) => {
			const lang = resolveModelLanguage(modelMetadata.capabilities, previous.lang)
			return lang === previous.lang ? previous : { ...previous, lang }
		})
	}, [modelMetadata, setModelOptions])

	useEffect(() => {
		setIsFirstRun(false)
	}, [])

	useEffect(() => {
		if (theme === 'dark') {
			document.documentElement.classList.add('dark')
		} else {
			document.documentElement.classList.remove('dark')
		}
		// Keep the native window appearance in sync so macOS vibrancy (glass sidebar)
		// renders light glass in light mode instead of the system appearance.
		try {
			void getCurrentWebviewWindow().setTheme(theme)
		} catch {
			/* browser mode */
		}
	}, [theme])

	function setLanguageDefaults() {
		if (supportedLanguages[preference.displayLanguage]) {
			const preferred = preference.displayLanguage.split('-')[0].toLowerCase()
			const lang = resolveModelLanguage(modelMetadata?.capabilities, preferred)
			preference.setModelOptions({ ...preference.modelOptions, lang })
			preference.setTextAreaDirection(getTextDirection())
		}
	}
	useEffect(() => {
		if (!isMounted.current) {
			isMounted.current = true
			return
		}
		if (previousLanguage.current !== getLocale() || isFirstRun) {
			previousLanguage.current = getLocale()
			setLanguageDefaults()
		}
	}, [language, isFirstRun])

	function setDisplayLanguage(nextLanguage: SetStateAction<string>) {
		const resolvedLanguage = typeof nextLanguage === 'function' ? nextLanguage(language) : nextLanguage
		if (!supportedLanguages[resolvedLanguage]) return
		if (resolvedLanguage !== getLocale()) setLocale(resolvedLanguage as never, { reload: false })
		setLanguage(resolvedLanguage)
	}

	useEffect(() => {
		if (!supportedLanguages[language]) {
			setLanguage('en-US')
		}
	}, [language, setLanguage])

	function resetOptions() {
		setSoundOnFinish(defaultOptions.soundOnFinish)
		setFocusOnFinish(defaultOptions.focusOnFinish)
		setModelOptions(defaultOptions.modelOptions)
		setFfmpegOptions(defaultOptions.ffmpegOptions)
		setProjectsPath(null)
		setAi(DEFAULT_AI)
		setMeetingDetectionEnabled(false)
		setAutoTranscribeAfterRecording(false)
		message(m.successAction())
	}

	function enableSubtitlesPreset() {
		setModelOptions({ ...preference.modelOptions, word_timestamps: true })
		setTextFormatTranscript('srt')
		message(m.successAction())
	}

	const preference: Preference = {
		enableSubtitlesPreset,
		ai,
		setAi,
		resetOptions,
		setLanguageDirections: setLanguageDefaults,
		modelOptions,
		setModelOptions,
		projectsPath,
		setProjectsPath,
		textFormatTranscript,
		setTextFormatTranscript,
		textFormatSummary,
		setTextFormatSummary,
		textAreaDirection,
		setTextAreaDirection,
		skippedSetup,
		setSkippedSetup,
		closeToTray,
		setCloseToTray,
		preventSleep,
		setPreventSleep,
		displayLanguage: language,
		setDisplayLanguage,
		soundOnFinish,
		setSoundOnFinish,
		focusOnFinish,
		setFocusOnFinish,
		modelPath,
		setModelPath,
		modelMetadata,
		setModelMetadata,
		modelDisplayNames,
		setModelDisplayNames,
		theme,
		setTheme,
		homeTab,
		setHomeTab,
		ffmpegOptions,
		setFfmpegOptions,
		ytDlpVersion,
		setYtDlpVersion,
		shouldCheckYtDlpVersion,
		setShouldCheckYtDlpVersion,
		ytDlpLastUpdateCheck,
		setYtDlpLastUpdateCheck,
		ytDlpDeclinedVersion,
		setYtDlpDeclinedVersion,
		autoExport,
		setAutoExport,
		advancedTranscribeOptions,
		setAdvancedTranscribeOptions,
		recentLanguages,
		setRecentLanguages,
		diarizeEnabled,
		setDiarizeEnabled,
		diarizationModelId,
		setDiarizationModelId,
		vadModelId,
		setVadModelId,
		voiceMemoryEnabled,
		setVoiceMemoryEnabled,
		embeddingModelId,
		setEmbeddingModelId,
		autoNameAt,
		setAutoNameAt,
		askAt,
		setAskAt,
		stableTimestampsEnabled,
		setStableTimestampsEnabled,
		chunkSeconds,
		setChunkSeconds,
		exportOptions,
		setExportOptions,
		gpuDevice,
		noGpu,
		setNoGpu,
		setGpuDevice,
		unloadTimeoutMinutes,
		cpuVariant,
		setCpuVariant,
		setUnloadTimeoutMinutes,
		saveTranscripts,
		setSaveTranscripts,
		meetingDetectionEnabled,
		setMeetingDetectionEnabled,
		autoTranscribeAfterRecording,
		setAutoTranscribeAfterRecording,
	}

	return <PreferenceContext.Provider value={preference}>{children}</PreferenceContext.Provider>
}

import { invoke } from '@tauri-apps/api/core'
import { ask, open } from '@tauri-apps/plugin-dialog'
import { openUrl } from '@tauri-apps/plugin-opener'
import { platform } from '@tauri-apps/plugin-os'
import { useEffect, useRef, useState } from 'react'
import { m } from '~/paraglide/messages.js'
import { toast } from 'sonner'
import * as clipboard from '@tauri-apps/plugin-clipboard-manager'
import * as config from '~/lib/config'
import { NamedPath } from '~/lib/types'
import { debugBundleContents, prepareDebugBundle, prepareIssueReport, resetApp, type IssueReport } from '~/lib/app'
import { usePreferenceProvider } from '~/providers/preference'
import { useModelGates } from '~/providers/model-gates'
import { useToastProvider } from '~/providers/toast'
import { testConnection } from '~/lib/ai'
import { testAssistantConnection } from '~/lib/assistant-providers'
import { UnlistenFn, listen } from '@tauri-apps/api/event'
import { useNavigate } from 'react-router-dom'
import { load } from '@tauri-apps/plugin-store'
import { useStoreValue } from '~/lib/use-store-value'
import { getPrettyVersion, getVersionNumber } from '~/lib/logs'
import { cleanupPartialDownloads, listInstalledModels, resolveModelLanguage, type InstalledModel, type ModelMetadata } from '~/lib/model'
import { buildSkill, installSkill, type SkillTarget } from '~/lib/skill'
import { downloadSnapshot, subscribeDownloads } from '~/lib/downloads'
import { ensureRequiredVadModel } from '~/pages/model-selection'

export interface GpuDevice {
	index: number
	name: string
	description: string
	type: string
}

async function openModelPath() {
	const dst = await invoke<string>('get_models_folder')
	invoke('open_path', { path: dst })
}

async function openSelectedModel(path: string | null) {
	if (path) await invoke('open_path', { path })
}

async function openModelsUrl() {
	openUrl(config.modelsDocURL)
}

async function revealLogs() {
	await invoke<string>('show_log_path')
}

async function revealTemp() {
	await invoke<string>('show_temp_path')
}

async function copyLogs() {
	const logs = await invoke<string>('get_logs')
	const templated = `<details>
<summary>logs</summary>

\`\`\`console
${logs}
\`\`\`
</details>
`
	clipboard.writeText(templated)
}

export function viewModel() {
	const [isLogToFileSet, setLogToFile] = useStoreValue<boolean>('prefs_log_to_file')

	const [models, setModels] = useState<NamedPath[]>([])
	const [corruptModels, setCorruptModels] = useState<InstalledModel[]>([])
	const [appVersion, setAppVersion] = useState('')
	const [appVersionNumber, setAppVersionNumber] = useState('')
	const [defaultProjectsPath, setDefaultProjectsPath] = useState<string>('')
	const preference = usePreferenceProvider()
	const listenersRef = useRef<UnlistenFn[]>([])
	const [downloadURL, setDownloadURL] = useState('')
	const [apiBaseUrl, setApiBaseUrl] = useState<string | null>(null)
	// The user's persisted choice, not the shared process: transcription loads its model into
	// that same process, so whether it happens to be alive says nothing about the switch.
	const [apiEnabled, setApiEnabled] = useState(false)
	const [isStartingApiServer, setIsStartingApiServer] = useState(false)
	const [isStoppingApiServer, setIsStoppingApiServer] = useState(false)
	const [gpuDevices, setGpuDevices] = useState<GpuDevice[]>([])
	const isMacOS = platform() === 'macos'
	const navigate = useNavigate()
	const progressToast = useToastProvider()
	const modelGates = useModelGates()
	/** Result of the last AI connection test, shown inline next to the button. */
	const [aiTest, setAiTest] = useState<{ status: 'testing' } | { status: 'ok'; ms: number } | { status: 'error'; error: string } | null>(null)
	const [aiErrorCopied, setAiErrorCopied] = useState(false)
	const aiErrorCopyTimer = useRef<number | null>(null)
	/** Result of the last live-assistant test; the assistant shares the summary connection. */
	const [assistantTest, setAssistantTest] = useState<{ status: 'testing' } | { status: 'ok'; ms: number } | { status: 'error'; error: string } | null>(null)
	const [assistantErrorCopied, setAssistantErrorCopied] = useState(false)
	const assistantErrorCopyTimer = useRef<number | null>(null)
	/** The trimmed issue body, held until the person confirms it in the preview. */
	const [issueReport, setIssueReport] = useState<IssueReport | null>(null)
	/** The archive contents, held until the person confirms the bundle. */
	const [bundleContents, setBundleContents] = useState<string[] | null>(null)
	const [creatingBundle, setCreatingBundle] = useState(false)

	async function reportIssue() {
		try {
			setIssueReport(await prepareIssueReport())
		} catch (error) {
			console.error(error)
			toast.error(m.reportPrepareFailed({ error: String(error) }))
		}
	}

	function closeIssueReport() {
		setIssueReport(null)
	}

	async function showBundleContents() {
		try {
			setBundleContents(await debugBundleContents())
		} catch (error) {
			console.error(error)
			toast.error(String(error))
		}
	}

	function closeBundle() {
		setBundleContents(null)
	}

	async function createBundle() {
		setCreatingBundle(true)
		try {
			const path = await prepareDebugBundle()
			toast.success(m.debugBundleReady({ path }))
			setBundleContents(null)
		} catch (error) {
			console.error(error)
			toast.error(String(error))
		} finally {
			setCreatingBundle(false)
		}
	}

	function parseIntOr(value: string, fallback: number) {
		const n = parseInt(value, 10)
		return Number.isNaN(n) ? fallback : n
	}

	async function testAi() {
		setAiTest({ status: 'testing' })
		const result = await testConnection(preference.ai.connection)
		if (result.ok) setAiTest({ status: 'ok', ms: result.ms })
		else {
			console.error('AI connection test failed:', result.error)
			setAiTest({ status: 'error', error: result.error })
		}
	}

	async function testAssistant() {
		setAssistantTest({ status: 'testing' })
		const result = await testAssistantConnection(preference.ai.connection, preference.ai.assistant.timeoutSeconds)
		if (result.ok) setAssistantTest({ status: 'ok', ms: result.ms })
		else {
			console.error('Live assistant connection test failed:', result.error)
			setAssistantTest({ status: 'error', error: result.error })
		}
	}

	function copyAssistantError() {
		if (assistantTest?.status !== 'error') return
		clipboard.writeText(assistantTest.error)
		setAssistantErrorCopied(true)
		if (assistantErrorCopyTimer.current) window.clearTimeout(assistantErrorCopyTimer.current)
		assistantErrorCopyTimer.current = window.setTimeout(() => {
			setAssistantErrorCopied(false)
			assistantErrorCopyTimer.current = null
		}, 2000)
	}

	function copyAiError() {
		if (aiTest?.status !== 'error') return
		clipboard.writeText(aiTest.error)
		setAiErrorCopied(true)
		if (aiErrorCopyTimer.current) window.clearTimeout(aiErrorCopyTimer.current)
		aiErrorCopyTimer.current = window.setTimeout(() => {
			setAiErrorCopied(false)
			aiErrorCopyTimer.current = null
		}, 2000)
	}

	async function askAndReset() {
		const yes = await ask(m.resetAskDialog(), { kind: 'info' })
		if (yes) {
			resetApp()
		}
	}

	async function downloadModel() {
		if (!downloadURL) {
			return
		}
		navigate('/setup', { state: { downloadURL } })
	}

	async function loadMeta() {
		try {
			const prettyVersion = await getPrettyVersion()
			setAppVersion(prettyVersion)
			setAppVersionNumber(await getVersionNumber())
		} catch (e) {
			console.error(e)
		}
	}

	async function loadModels() {
		const installed = await listInstalledModels()
		const found = installed.filter((model) => model.valid)
		setModels(found)
		setCorruptModels(installed.filter((model) => !model.valid))
		// A file that fails its integrity check is not a model the app can select, even though it
		// sits in the folder with the right extension.
		if (preference.modelPath && !found.some((model) => model.path === preference.modelPath)) {
			preference.setModelPath(null)
		}
	}

	async function getDefaultModel() {
		if (!preference.modelPath) {
			const files = (await listInstalledModels()).filter((model) => model.valid)
			if (files.length > 0) {
				preference.setModelPath(files[0].path)
			}
		}
	}

	/** Replace a broken model in place, so a retry never leaves a second copy next to the bad file. */
	function redownloadModel(model: InstalledModel) {
		navigate('/setup', { state: { replacePath: model.path } })
	}

	async function readModelMetadata(modelPath: string) {
		try {
			return await invoke<ModelMetadata>('get_model_metadata', { modelPath })
		} catch (error) {
			// Unknown GGUF formats may still be loadable by Server (for example Whisper GGUF).
			console.error('failed to read GGUF metadata:', error)
			return null
		}
	}

	function applyModelLanguage(metadata: ModelMetadata | null) {
		if (!metadata) return
		const lang = resolveModelLanguage(metadata.capabilities, preference.modelOptions.lang)
		if (lang === preference.modelOptions.lang) return
		preference.setModelOptions({ ...preference.modelOptions, lang })
	}

	async function selectModel(modelPath: string) {
		const metadata = await readModelMetadata(modelPath)
		if (!(await ensureRequiredVadModel(metadata, preference.vadModelId))) return
		preference.setModelMetadata(metadata)
		applyModelLanguage(metadata)
		preference.setModelPath(modelPath)
	}

	async function changeProjectsPath() {
		const path = await open({ directory: true, multiple: false })
		if (path) {
			preference.setProjectsPath(path)
		}
	}

	async function resetProjectsPath() {
		preference.setProjectsPath(null)
	}

	async function changeModelsFolder() {
		const path = await open({ directory: true, multiple: false })
		if (path) {
			const store = await load(config.storeFilename)
			await store.set('models_folder', path)
			await store.save()
			await loadModels()
			await getDefaultModel()
		}
	}

	async function onWindowFocus() {
		listenersRef.current.push(await listen('tauri://focus', loadModels))
		listenersRef.current.push(await listen('tauri://focus', refreshApiServerStatus))
	}

	async function loadGpuDevices() {
		try {
			const devices = await invoke<GpuDevice[]>('get_gpu_devices')
			setGpuDevices(devices)
		} catch (error) {
			console.error(error)
			setGpuDevices([])
		}
	}

	async function refreshApiServerStatus() {
		try {
			const [enabled, baseUrl] = await Promise.all([invoke<boolean>('api_server_enabled'), invoke<string | null>('get_api_base_url')])
			setApiEnabled(enabled)
			setApiBaseUrl(baseUrl)
		} catch (error) {
			console.error(error)
			setApiEnabled(false)
			setApiBaseUrl(null)
		}
	}

	async function startApiServer() {
		try {
			setIsStartingApiServer(true)
			const baseUrl = await invoke<string>('start_api_server', { unloadTimeoutMinutes: preference.unloadTimeoutMinutes })
			setApiEnabled(true)
			setApiBaseUrl(baseUrl)
		} catch (error) {
			console.error(error)
		} finally {
			setIsStartingApiServer(false)
		}
	}

	async function copyAgentSkill() {
		if (!apiBaseUrl) return
		try {
			await clipboard.writeText(await buildSkill(apiBaseUrl))
			toast.success(m.agentInstructionsCopied())
		} catch (error) {
			console.error(error)
			toast.error(m.localApiUnreachable())
		}
	}

	/** Write the same skill to disk, so every future agent session has it instead of one pasted chat. */
	async function installAgentSkill(target: SkillTarget) {
		if (!apiBaseUrl) return
		try {
			const path = await installSkill(target, apiBaseUrl)
			toast.success(m.agentSkillInstalled({ path }))
		} catch (error) {
			console.error('failed to install the agent skill:', error)
			toast.error(String(error))
		}
	}

	/** Show the settings file in the file manager, so it can be opened, edited or handed to an agent. */
	async function revealConfigFile() {
		try {
			const path = await invoke<string>('get_config_path')
			await invoke('open_path', { path })
		} catch (error) {
			console.error('failed to reveal the config file:', error)
			toast.error(String(error))
		}
	}

	async function stopApiServer() {
		try {
			setIsStoppingApiServer(true)
			await invoke<boolean>('stop_api_server')
			setApiEnabled(false)
			setApiBaseUrl(null)
		} catch (error) {
			console.error(error)
		} finally {
			setIsStoppingApiServer(false)
		}
	}

	useEffect(() => {
		loadMeta()
		// Unresumable leftovers from an interrupted download only take up space.
		cleanupPartialDownloads().then(loadModels).catch(console.error)
		getDefaultModel()
		refreshApiServerStatus()
		loadGpuDevices()
		onWindowFocus()
		invoke<string>('get_default_projects_path').then(setDefaultProjectsPath).catch(console.error)
		return () => {
			listenersRef.current.forEach((unlisten) => unlisten())
		}
	}, [])

	// A changed connection makes the last test results stale.
	useEffect(() => {
		setAiTest(null)
		setAssistantTest(null)
	}, [preference.ai.connection])

	useEffect(() => {
		return () => {
			if (aiErrorCopyTimer.current) window.clearTimeout(aiErrorCopyTimer.current)
		}
	}, [])

	// The shared toast follows the registry, so parallel downloads show one coherent line:
	// the latest-touched file with its progress, plus the in-flight count when there are several.
	useEffect(() => {
		function syncToast() {
			const { latest, count } = downloadSnapshot()
			if (!latest) {
				progressToast.setOpen(false)
				progressToast.setProgress(null)
				return
			}
			progressToast.setMessage(count > 1 ? m.downloadingModels({ count }) : m.downloadingModelFile({ name: latest.name }))
			progressToast.setProgress(latest.progress)
			progressToast.setOpen(true)
		}
		syncToast()
		return subscribeDownloads(syncToast)
	}, [])

	return {
		copyLogs,
		isLogToFileSet,
		setLogToFile,
		downloadModel,
		downloadURL,
		setDownloadURL,
		apiBaseUrl,
		apiEnabled,
		isStartingApiServer,
		isStoppingApiServer,
		startApiServer,
		stopApiServer,
		refreshApiServerStatus,
		copyAgentSkill,
		installAgentSkill,
		revealConfigFile,
		preference: preference,
		askAndReset,
		openModelPath,
		openSelectedModel,
		openModelsUrl,
		revealLogs,
		revealTemp,
		models,
		corruptModels,
		redownloadModel,
		appVersion,
		appVersionNumber,
		reportIssue,
		issueReport,
		closeIssueReport,
		bundleContents,
		creatingBundle,
		showBundleContents,
		createBundle,
		closeBundle,
		loadModels,
		selectModel,
		changeModelsFolder,
		changeProjectsPath,
		resetProjectsPath,
		defaultProjectsPath,
		gpuDevices,
		isMacOS,
		aiTest,
		aiErrorCopied,
		testAi,
		copyAiError,
		assistantTest,
		assistantErrorCopied,
		testAssistant,
		copyAssistantError,
		toggleDiarization: modelGates.toggleDiarization,
		handleStableTimestampsToggle: modelGates.toggleStableTimestamps,
		parseIntOr,
	}
}

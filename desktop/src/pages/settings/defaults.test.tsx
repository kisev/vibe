// @vitest-environment jsdom
//
// Pins the recording-quality defaults of the settings-ui spec: a fresh
// configuration — no persisted key at all — starts with loudness
// normalization and speaker separation on. The defaults live in the
// preference provider's `usePersisted` fallbacks, so this mounts the real
// provider over the real config store with an empty store file, which is
// exactly what a fresh install loads.
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { loadConfigStore } from '~/lib/config-store'
import { PreferenceProvider, usePreferenceProvider } from '~/providers/preference'

vi.mock('@tauri-apps/plugin-store', () => ({
	// An empty store file: every read falls back to the default, like a fresh install.
	load: async () => ({
		entries: async () => [] as Array<[string, unknown]>,
		set: async () => {},
		delete: async () => {},
	}),
}))
vi.mock('@tauri-apps/api/event', () => ({
	listen: async () => () => {},
}))
vi.mock('~/lib/keep-awake', () => ({
	KEEP_AWAKE: { background: 'background', meeting: 'meeting', transcribe: 'transcribe' },
	startKeepAwake: async () => {},
	stopKeepAwake: async () => {},
}))
vi.mock('~/lib/diarization-migration', () => ({
	runDiarizationMigration: async () => true,
	sweepLegacyDiarizationFiles: async () => {},
}))
vi.mock('@tauri-apps/api/webviewWindow', () => ({
	getCurrentWebviewWindow: () => ({ setTheme: () => {} }),
}))
vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn() }))
vi.mock('sonner', () => ({ toast: { warning: vi.fn(), success: vi.fn(), error: vi.fn() } }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => ({})) }))

/** Reads the two default-backed values out of the provider, like any settings row would. */
function Probe() {
	const preference = usePreferenceProvider()
	return (
		<ul>
			<li data-testid="normalize-loudness">{String(preference.ffmpegOptions.normalize_loudness)}</li>
			<li data-testid="diarize">{String(preference.diarizeEnabled)}</li>
		</ul>
	)
}

describe('recording-quality defaults', () => {
	it('enables loudness normalization and speaker separation for a fresh configuration', async () => {
		await loadConfigStore()
		render(
			<PreferenceProvider>
				<Probe />
			</PreferenceProvider>,
		)

		expect(screen.getByTestId('normalize-loudness').textContent).toBe('true')
		expect(screen.getByTestId('diarize').textContent).toBe('true')
	})
})

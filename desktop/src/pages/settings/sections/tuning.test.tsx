// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '~/components/ui/tooltip'
import { m } from '~/paraglide/messages.js'
import type { ModelCapabilities } from '~/lib/model'
import type { SettingsViewModel } from './shared'
import { parseChunkSeconds, TuningSection } from './tuning'

afterEach(cleanup)

const whisper: ModelCapabilities = {
	engine: 'whisper',
	requires_vad: false,
	languages: ['en'],
	language_detection: true,
	streaming: true,
	translation: true,
	timestamps: true,
	text_prompts: true,
	stable_timestamps: true,
	decoding_options: true,
}

const gigaam: ModelCapabilities = {
	engine: 'gigaam',
	requires_vad: true,
	languages: ['ru'],
	language_detection: false,
	streaming: false,
	translation: false,
	timestamps: true,
	text_prompts: false,
	stable_timestamps: false,
	decoding_options: false,
	max_input_seconds: 25,
}

function vmWith(capabilities: ModelCapabilities) {
	return {
		preference: {
			modelMetadata: { format: 'gguf', capabilities },
			modelOptions: { lang: 'en', verbose: false },
			diarizeEnabled: false,
			stableTimestampsEnabled: false,
			chunkSeconds: null,
			setChunkSeconds: vi.fn(),
		},
		handleStableTimestampsToggle: vi.fn(),
		toggleDiarization: vi.fn(),
	} as unknown as SettingsViewModel
}

function renderTuning(vm: SettingsViewModel) {
	return render(
		<TooltipProvider>
			<TuningSection vm={vm} onOpenWhisper={vi.fn()} onOpenAudio={vi.fn()} />
		</TooltipProvider>,
	)
}

describe('tuning section engine gating', () => {
	it('offers stable timestamps and Whisper options for Whisper models', () => {
		renderTuning(vmWith(whisper))

		expect(screen.getByText(m.enableStableTimestamps())).toBeTruthy()
		expect(screen.getByText(m.whisperOptions())).toBeTruthy()
		expect(screen.queryByText(m.whisperOnlyOptionsNote())).toBeNull()
	})

	it('hides both for GigaAM but keeps diarization and audio processing', () => {
		renderTuning(vmWith(gigaam))

		expect(screen.queryByText(m.enableStableTimestamps())).toBeNull()
		expect(screen.queryByText(m.whisperOptions())).toBeNull()
		expect(screen.getByText(m.whisperOnlyOptionsNote())).toBeTruthy()
		expect(screen.getByText(m.enableDiarization())).toBeTruthy()
		expect(screen.getByText(m.audioProcessing())).toBeTruthy()
	})

	it('keeps the speaker-separation toggle standing alone when the note shows', () => {
		renderTuning(vmWith(gigaam))

		// The note explains the Whisper options this model hides; it must not sit in the
		// speaker row, where it read as a limit on speaker separation. The toggle keeps
		// its own explanation, and the note renders exactly once — beside the Whisper
		// options group.
		const speakerRow = screen.getByRole('switch').parentElement?.parentElement
		expect(speakerRow?.textContent).not.toContain(m.whisperOnlyOptionsNote())
		expect(speakerRow?.textContent).toContain(m.infoDiarization())
		expect(screen.getAllByText(m.whisperOnlyOptionsNote())).toHaveLength(1)
	})

	it('offers the chunk length to a bounded engine', () => {
		renderTuning(vmWith(gigaam))
		expect(screen.getByLabelText(m.chunkLength())).toBeTruthy()
	})

	it('hides the chunk length from an unbounded engine', () => {
		renderTuning(vmWith(whisper))
		expect(screen.queryByLabelText(m.chunkLength())).toBeNull()
	})

	it('keys option visibility off capability flags, not the engine name', () => {
		// A model that is not Whisper by name but reports Whisper-grade flags gets the same controls.
		const futureEngine = {
			...gigaam,
			engine: 'some-future-engine',
			stable_timestamps: true,
			decoding_options: true,
		}
		renderTuning(vmWith(futureEngine))
		expect(screen.getByText(m.enableStableTimestamps())).toBeTruthy()
		expect(screen.getByText(m.whisperOptions())).toBeTruthy()
		expect(screen.queryByText(m.whisperOnlyOptionsNote())).toBeNull()
	})

	it('clamps an oversized chunk length to the engine maximum', () => {
		const vm = vmWith(gigaam)
		renderTuning(vm)
		fireEvent.change(screen.getByLabelText(m.chunkLength()), { target: { value: '999' } })
		expect(vm.preference.setChunkSeconds).toHaveBeenCalledWith(25)
	})

	it('parses the chunk length: empty restores the default, values clamp into range', () => {
		expect(parseChunkSeconds('', 25)).toBeNull()
		expect(parseChunkSeconds('8', 25)).toBe(8)
		expect(parseChunkSeconds('999', 25)).toBe(25)
		expect(parseChunkSeconds('0', 25)).toBe(1)
		expect(parseChunkSeconds('abc', 25)).toBeNull()
	})
})

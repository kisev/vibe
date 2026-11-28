// @vitest-environment jsdom
//
// Pins the reset behavior of the settings-ui spec: "Reset audio processing"
// restores loudness normalization on, not off, whatever the current values are.
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '~/components/ui/tooltip'
import { m } from '~/paraglide/messages.js'
import { AudioProcessingSection } from './audio-processing'
import type { SettingsViewModel } from './shared'

afterEach(cleanup)

const setFfmpegOptions = vi.fn()

function renderSection(ffmpegOptions: { normalize_loudness: boolean; custom_command: string | null }) {
	render(
		<TooltipProvider>
			<AudioProcessingSection vm={{ preference: { ffmpegOptions, setFfmpegOptions } } as unknown as SettingsViewModel} />
		</TooltipProvider>,
	)
}

describe('reset audio processing', () => {
	it('restores loudness normalization on when it was off', async () => {
		const user = userEvent.setup()
		renderSection({ normalize_loudness: false, custom_command: '-af something' })

		await user.click(screen.getByText(m.resetAudioProcessing()))

		expect(setFfmpegOptions).toHaveBeenCalledWith({ normalize_loudness: true, custom_command: null })
	})

	it('clears a custom command while keeping normalization on', async () => {
		const user = userEvent.setup()
		renderSection({ normalize_loudness: true, custom_command: '-af loudnorm=I=-16' })

		await user.click(screen.getByText(m.resetAudioProcessing()))

		expect(setFfmpegOptions).toHaveBeenCalledWith({ normalize_loudness: true, custom_command: null })
	})
})

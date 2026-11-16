// @vitest-environment jsdom

import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '~/components/ui/tooltip'
import { m } from '~/paraglide/messages.js'
import { encodeEmbedding, emptyProfiles, type SpeakerProfilesFile } from '~/lib/speaker-profiles'
import type { SettingsViewModel } from './shared'
import { SpeakerProfilesSection } from './speaker-profiles'

const mocks = vi.hoisted(() => ({
	mutate: vi.fn(),
	setVoiceMemoryEnabled: vi.fn(),
	setAutoNameAt: vi.fn(),
	setAskAt: vi.fn(),
}))

let file: SpeakerProfilesFile

vi.mock('~/lib/use-speaker-profiles', () => ({
	useSpeakerProfiles: () => ({ profiles: file.profiles, loading: false, mutate: mocks.mutate }),
}))

function sample(recordedAt: string) {
	return { ...encodeEmbedding([1, 0, 0]), recordedAt }
}

beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false
	Element.prototype.releasePointerCapture ??= () => {}
	Element.prototype.setPointerCapture ??= () => {}
	Element.prototype.scrollIntoView ??= () => {}
})

beforeEach(() => {
	file = {
		version: 1,
		profiles: [
			{
				id: 'a',
				name: 'Анна',
				createdAt: '2026-01-01T00:00:00.000Z',
				updatedAt: '2026-01-01T00:00:00.000Z',
				samples: [sample('2026-01-01T00:00:00.000Z'), sample('2026-01-05T00:00:00.000Z')],
			},
			{
				id: 'b',
				name: 'Boris',
				createdAt: '2026-01-02T00:00:00.000Z',
				updatedAt: '2026-01-02T00:00:00.000Z',
				samples: [sample('2026-01-02T00:00:00.000Z')],
			},
		],
	}
	mocks.mutate.mockReset()
	mocks.mutate.mockImplementation(async (change: (current: SpeakerProfilesFile) => SpeakerProfilesFile) => {
		file = change(file)
	})
})

afterEach(cleanup)

function renderSection() {
	const preference = {
		voiceMemoryEnabled: true,
		setVoiceMemoryEnabled: mocks.setVoiceMemoryEnabled,
		autoNameAt: 75,
		setAutoNameAt: mocks.setAutoNameAt,
		askAt: 50,
		setAskAt: mocks.setAskAt,
	}
	const vm = { preference } as unknown as SettingsViewModel
	return render(
		<TooltipProvider>
			<SpeakerProfilesSection vm={vm} />
		</TooltipProvider>,
	)
}

describe('voice profiles section', () => {
	it('lists every profile with its recordings and last heard date', () => {
		renderSection()
		expect(screen.getAllByText('Анна').length).toBeGreaterThan(0)
		expect(screen.getAllByText('Boris').length).toBeGreaterThan(0)
		expect(screen.getByText(/2 recordings/)).toBeTruthy()
		expect(screen.getByText(/1 recordings/)).toBeTruthy()
		expect(screen.getAllByText(/Last heard/).length).toBeGreaterThan(0)
	})

	it('explains that profiles keep no audio and what merging does', () => {
		renderSection()
		const description = `${m.voiceProfilesNoAudioInfo()} ${m.voiceProfilesMergeInfo()}`
		expect(screen.getByText((_, element) => element?.tagName === 'P' && element.textContent === description)).toBeTruthy()
	})

	it('renames a profile without touching its samples', async () => {
		const { container } = renderSection()
		const row = container.querySelector('[data-profile="a"]') as HTMLElement
		const input = within(row).getByLabelText(m.voiceProfileRename())
		await userEvent.clear(input)
		await userEvent.type(input, 'Anna')
		await userEvent.click(within(row).getByRole('button', { name: m.save() }))

		const renamed = file.profiles.find((profile) => profile.id === 'a')
		expect(renamed?.name).toBe('Anna')
		expect(renamed?.samples).toHaveLength(2)
	})

	it('merges this profile into the chosen one', async () => {
		const { container } = renderSection()
		const row = container.querySelector('[data-profile="a"]') as HTMLElement
		await userEvent.click(within(row).getByRole('button', { name: m.voiceProfileMergeAction() }))

		expect(file.profiles).toHaveLength(1)
		expect(file.profiles[0].id).toBe('b')
		expect(file.profiles[0].samples).toHaveLength(3)
	})

	it('deletes a profile after confirmation', async () => {
		const { container } = renderSection()
		const row = container.querySelector('[data-profile="b"]') as HTMLElement
		await userEvent.click(within(row).getByRole('button', { name: m.voiceProfileDelete() }))
		expect(screen.getByText(m.voiceProfileDeleteConfirm({ name: 'Boris' }))).toBeTruthy()
		await userEvent.click(screen.getByRole('button', { name: m.delete() }))

		expect(file.profiles.map((profile) => profile.id)).toEqual(['a'])
	})

	it('shows an empty list as guidance, not a blank card', () => {
		file = emptyProfiles()
		renderSection()
		expect(screen.getByText(m.voiceProfilesEmpty())).toBeTruthy()
	})

	it('toggles voice memory', async () => {
		renderSection()
		await userEvent.click(screen.getByRole('switch'))
		expect(mocks.setVoiceMemoryEnabled).toHaveBeenCalled()
	})
})

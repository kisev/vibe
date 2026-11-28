// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { m } from '~/paraglide/messages.js'
import { TooltipProvider } from '~/components/ui/tooltip'
import type { Job } from '../hooks/use-transcribe-queue'
import MeetingVariantsBar from './meeting-variants'

const queue = vi.hoisted(() => ({
	selectVariant: vi.fn(async () => true),
	deleteVariant: vi.fn(async () => true),
	rerunMeeting: vi.fn(async () => true),
}))
const ask = vi.hoisted(() => vi.fn(async () => false))
const toastError = vi.hoisted(() => vi.fn())

vi.mock('../session', () => ({ useSession: () => ({ queue }) }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ ask }))
vi.mock('sonner', () => ({ toast: { error: toastError } }))
vi.mock('~/providers/preference', () => ({
	usePreferenceProvider: () => ({ modelDisplayNames: {}, modelPath: '/models/ggml-base.bin', modelOptions: { lang: 'en' } }),
}))
vi.mock('~/lib/meeting-store', () => ({
	variantsWithAvailability: async (_folder: string, variants: unknown[]) => variants,
}))
vi.mock('~/lib/model', () => ({
	getModelDisplayName: (name: string) => name,
	modelDisplayName: (_displayNames: Record<string, string>, path: string) => path,
	listInstalledModels: async () => [],
}))

beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false
	Element.prototype.releasePointerCapture ??= () => {}
	Element.prototype.setPointerCapture ??= () => {}
	Element.prototype.scrollIntoView ??= () => {}
})

beforeEach(() => {
	ask.mockReset().mockResolvedValue(false)
	queue.deleteVariant.mockReset().mockResolvedValue(true)
	toastError.mockClear()
})

afterEach(cleanup)

function job(overrides: Partial<Job> = {}): Job {
	return {
		id: 'job-1',
		name: 'Standup',
		path: '/projects/Standup/audio.wav',
		status: 'done',
		progress: 100,
		segments: [],
		meeting: { folder: '/projects/Standup', id: 'meeting-1', name: 'Standup' },
		variants: [
			{ id: 'v1', createdAt: '2026-07-04T10:00:00.000Z', modelPath: '/models/ggml-base.bin', language: 'en', file: 'v1.json' },
			{ id: 'v2', createdAt: '2026-07-05T10:00:00.000Z', modelPath: '/models/ggml-small.bin', language: 'ru', file: 'v2.json' },
		],
		activeVariantId: 'v2',
		...overrides,
	}
}

describe('meeting variants bar', () => {
	it('names the selector and gives each date as a transcription date', async () => {
		render(
			<TooltipProvider>
				<MeetingVariantsBar job={job()} onCompare={vi.fn()} />
			</TooltipProvider>,
		)

		expect(screen.getByText(m.variantSelector())).toBeTruthy()
		await userEvent.click(screen.getByRole('combobox'))

		// Both options say when they were transcribed, not when the meeting happened.
		expect((await screen.findAllByText(/Transcribed/)).length).toBeGreaterThanOrEqual(2)
		expect(screen.getAllByText(new RegExp(m.variantActive())).length).toBeGreaterThan(0)
	})

	it('gates only this transcript while it is re-running', () => {
		const { rerender } = render(
			<TooltipProvider>
				<MeetingVariantsBar job={job({ status: 'running' })} onCompare={vi.fn()} />
			</TooltipProvider>,
		)
		expect((screen.getByRole('button', { name: m.rerunMeeting() }) as HTMLButtonElement).disabled).toBe(true)
		expect((screen.getByRole('combobox') as HTMLButtonElement).disabled).toBe(true)

		rerender(
			<TooltipProvider>
				<MeetingVariantsBar job={job({ status: 'done' })} onCompare={vi.fn()} />
			</TooltipProvider>,
		)
		expect((screen.getByRole('button', { name: m.rerunMeeting() }) as HTMLButtonElement).disabled).toBe(false)
		expect((screen.getByRole('combobox') as HTMLButtonElement).disabled).toBe(false)
	})

	it('confirms the variant delete and names the failure when the removal is refused', async () => {
		render(
			<TooltipProvider>
				<MeetingVariantsBar job={job()} onCompare={vi.fn()} />
			</TooltipProvider>,
		)

		ask.mockResolvedValue(true)
		queue.deleteVariant.mockResolvedValue(false)
		await userEvent.click(screen.getByRole('button', { name: m.deleteVariant() }))

		// The dialog promises exactly a variant delete, and the refused removal is named.
		expect(ask).toHaveBeenCalledWith(m.deleteVariantBody(), { title: m.deleteVariant(), kind: 'warning' })
		expect(queue.deleteVariant).toHaveBeenCalledWith('job-1', 'v2')
		expect(toastError).toHaveBeenCalledWith(
			m.deleteTranscriptionFailed({ name: 'Standup' }),
			expect.objectContaining({
				description: m.deleteFailedInUse(),
			}),
		)
	})

	it('deletes the confirmed variant silently when the removal succeeds', async () => {
		render(
			<TooltipProvider>
				<MeetingVariantsBar job={job()} onCompare={vi.fn()} />
			</TooltipProvider>,
		)

		ask.mockResolvedValue(true)
		await userEvent.click(screen.getByRole('button', { name: m.deleteVariant() }))

		expect(queue.deleteVariant).toHaveBeenCalledWith('job-1', 'v2')
		expect(toastError).not.toHaveBeenCalled()
	})
})

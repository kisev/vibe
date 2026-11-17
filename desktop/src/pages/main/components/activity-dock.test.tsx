// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { m } from '~/paraglide/messages.js'
import type { Job } from '../hooks/use-transcribe-queue'
import ActivityDock from './activity-dock'

const queue = vi.hoisted(() => ({
	jobs: [] as Job[],
	selectedId: null as string | null,
	selectJob: vi.fn((id: string) => {
		queue.selectedId = id
	}),
	cancelJob: vi.fn(),
}))

vi.mock('../session', () => ({ useSession: () => ({ queue }) }))
vi.mock('~/providers/preference', () => ({
	usePreferenceProvider: () => ({
		modelPath: '/models/ggml-base.bin',
		modelDisplayNames: { '/models/ggml-base.bin': 'Base' },
		modelOptions: { lang: 'en' },
	}),
}))
vi.mock('~/lib/model', () => ({ getModelDisplayName: (name: string) => name }))

beforeEach(() => {
	queue.jobs = []
	queue.selectedId = null
	queue.selectJob.mockClear()
	queue.cancelJob.mockClear()
})

afterEach(cleanup)

function job(overrides: Partial<Job> = {}): Job {
	return {
		id: 'job-1',
		name: 'Standup',
		path: '/projects/Standup/audio.wav',
		status: 'running',
		progress: 0,
		segments: [],
		...overrides,
	}
}

describe('the activity dock', () => {
	it('lists every running and queued job with its meeting, model, language and progress', () => {
		queue.jobs = [
			job({
				id: 'job-a',
				name: 'Weekly sync',
				status: 'running',
				progress: 42,
				meeting: { folder: '/projects/Weekly sync', id: 'm1', name: 'Weekly sync' },
			}),
			job({
				id: 'job-b',
				name: 'Interview',
				status: 'queued',
				progress: 0,
				runLanguage: 'ru',
				meeting: { folder: '/projects/Interview', id: 'm2', name: 'Interview' },
			}),
			job({ id: 'job-c', name: 'Finished', status: 'done', progress: 100 }),
		]

		render(<ActivityDock />)

		expect(screen.getByRole('region', { name: m.activityTitle() })).toBeTruthy()
		expect(screen.getByText(/Weekly sync/)).toBeTruthy()
		expect(screen.getByText(/Interview/)).toBeTruthy()
		expect(screen.queryByText('Finished')).toBeNull()
		// The running job keeps a real progress bar, the queued one says it is waiting.
		expect(screen.getByRole('progressbar', { name: 'Weekly sync' }).getAttribute('aria-valuenow')).toBe('42')
		expect(screen.getByText(/42%/)).toBeTruthy()
		expect(screen.getByText(m.queued())).toBeTruthy()
		// Model and language travel with each entry.
		expect(screen.getAllByText(/Base/).length).toBe(2)
		expect(screen.getByText(/Base · RU/)).toBeTruthy()
	})

	it('keeps the running progress visible after another job is selected', async () => {
		const user = userEvent.setup()
		queue.jobs = [
			job({
				id: 'job-a',
				name: 'Weekly sync',
				status: 'running',
				progress: 42,
				meeting: { folder: '/projects/Weekly sync', id: 'm1', name: 'Weekly sync' },
			}),
			job({
				id: 'job-b',
				name: 'Interview',
				status: 'queued',
				meeting: { folder: '/projects/Interview', id: 'm2', name: 'Interview' },
			}),
		]
		const { rerender } = render(<ActivityDock />)

		await user.click(screen.getByRole('button', { name: m.activityOpenJob({ name: 'Interview' }) }))
		expect(queue.selectJob).toHaveBeenCalledWith('job-b')

		// The dock is independent of the selected meeting: job A's progress is still on screen.
		rerender(<ActivityDock />)
		expect(screen.getByRole('progressbar', { name: 'Weekly sync' }).getAttribute('aria-valuenow')).toBe('42')
		expect(screen.getByText(/Transcribing\.\.\. 42%/)).toBeTruthy()
	})

	it('cancels one entry without touching the rest of the queue', async () => {
		const user = userEvent.setup()
		queue.jobs = [
			job({ id: 'job-a', name: 'Weekly sync', status: 'running', progress: 10 }),
			job({ id: 'job-b', name: 'Interview', status: 'queued' }),
		]
		render(<ActivityDock />)

		await user.click(screen.getByRole('button', { name: `${m.cancel()} Interview` }))
		expect(queue.cancelJob).toHaveBeenCalledWith('job-b')
		expect(queue.cancelJob).toHaveBeenCalledTimes(1)
	})
})

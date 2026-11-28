// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { m } from '~/paraglide/messages.js'
import type { Job } from '../hooks/use-transcribe-queue'
import FileQueue from './file-queue'

const queue = vi.hoisted(() => ({
	jobs: [] as Job[],
	batch: null,
	running: false,
	isAborting: false,
	selectJob: vi.fn(),
	cancelAll: vi.fn(),
}))

vi.mock('../session', () => ({ useSession: () => ({ queue }) }))

afterEach(cleanup)

function jobWith(overrides: Partial<Job>): Job {
	return {
		id: 'job-1',
		name: 'standup',
		path: '/user/standup.mp3',
		status: 'done',
		progress: 100,
		segments: [{ start: 0, stop: 100, text: 'Hello' }],
		...overrides,
	}
}

describe('the file queue', () => {
	it('shows a finished row as transcribed', () => {
		queue.jobs = [jobWith({ seconds: 12 })]
		render(<FileQueue />)
		expect(screen.getByText(m.transcribeTook({ total: '12' }))).toBeTruthy()
	})

	it('shows the failed save on the row of a finished job', () => {
		queue.jobs = [jobWith({ saveError: m.mediaCopySaveFailed() })]
		render(<FileQueue />)
		// The transcript stays in the session: the row remains, with its failure named.
		expect(screen.getByText('standup')).toBeTruthy()
		expect(screen.getByText(m.mediaCopySaveFailed())).toBeTruthy()
		expect(screen.queryByText(m.transcribed())).toBeNull()
	})
})

// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { m } from '~/paraglide/messages.js'
import { ReportPreview } from './report-preview'

const openUrl = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl }))

afterEach(cleanup)

const report = {
	title: 'inference failed',
	body: 'Vibe 1.0.0\n\n<details>\n<summary>logs</summary>\n\n```console\n<media>/audio.wav\n```\n</details>',
	url: 'https://github.com/kisev/vibe/issues/new?title=inference+failed',
}

describe('report preview', () => {
	it('shows the exact body that GitHub will receive', () => {
		render(<ReportPreview report={report} onClose={() => {}} />)
		expect(screen.getByText(m.reportPreviewTitle())).toBeTruthy()
		expect(screen.getByText(report.title)).toBeTruthy()
		const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
		expect(textarea.value).toBe(report.body)
	})

	it('opens the issue only after the person confirms', async () => {
		const onClose = vi.fn()
		render(<ReportPreview report={report} onClose={onClose} />)
		await userEvent.click(screen.getByRole('button', { name: m.reportOpen() }))
		expect(openUrl).toHaveBeenCalledWith(report.url)
		expect(onClose).toHaveBeenCalled()
	})

	it('renders nothing without a report', () => {
		render(<ReportPreview report={null} onClose={() => {}} />)
		expect(screen.queryByText(m.reportPreviewTitle())).toBeNull()
	})
})

import { expect, test, type Page } from '@playwright/test'
import { boot, mockCalls, overrideCommand, waitForCalls } from './helpers'

// The transcription queue is watched and cancelled from the left menu's "In progress"
// section. These checks run the real queue against the mock backend: a run in flight is
// listed there, a queued entry can be cancelled without touching the running one, "New
// transcription" no longer destroys a batch, and the completion sound belongs to a run
// that finished on its own.

/** The recents sidebar (the only aside that carries the "New transcription" action). */
const sidebar = (page: Page) => page.locator('aside').filter({ has: page.getByRole('button', { name: 'New transcription' }) })

/** A session row's cancel control; its accessible name is "Cancel <job name>". */
const cancelButton = (page: Page, name: string) => sidebar(page).getByRole('button', { name: `Cancel ${name}`, exact: true })

/**
 * The recents row of a saved meeting. A session row carries the same `title` while it runs, so
 * the row is identified by the actions menu that only the recents list has.
 */
const savedRow = (page: Page, name: string) =>
	sidebar(page)
		.locator('div.group')
		.filter({ has: page.locator(`button[title="${name}"]`) })
		.filter({ has: page.getByRole('button', { name: 'Transcript actions' }) })

/**
 * The app resolves the first installed model asynchronously at boot; a transcription started
 * before that fails with "No model selected". `get_model_metadata` is the first command the
 * preference fires once the path lands, so it is the readiness signal.
 */
async function waitForModel(page: Page): Promise<void> {
	await waitForCalls(page, 'get_model_metadata')
}

/** Pick files through the main page's drop zone, with the dialog returning exactly these paths. */
async function startFromFiles(page: Page, paths: string[]): Promise<void> {
	await overrideCommand(page, 'plugin:dialog|open', paths)
	await page.getByRole('button', { name: 'Drop audio, video or a folder here' }).click()
}

/** Paths the queue handed to the backend, one per `transcribe` call. */
async function transcribedPaths(page: Page): Promise<string[]> {
	const calls = await mockCalls(page, 'transcribe')
	return calls.map((call) => String((call.args.options as { path?: unknown } | undefined)?.path ?? ''))
}

/** Record every `HTMLMediaElement.play()` call, so the completion sound is observable. */
async function recordMediaPlays(page: Page): Promise<void> {
	await page.addInitScript(() => {
		const target = window as unknown as { __vibeMediaPlays?: string[] }
		target.__vibeMediaPlays = []
		HTMLMediaElement.prototype.play = function patchedPlay(this: HTMLMediaElement) {
			target.__vibeMediaPlays?.push(this.currentSrc || this.src || 'audio')
			return Promise.resolve()
		}
	})
}

async function mediaPlays(page: Page): Promise<string[]> {
	return page.evaluate(() => (window as unknown as { __vibeMediaPlays?: string[] }).__vibeMediaPlays ?? [])
}

async function setup(page: Page): Promise<void> {
	await boot(page)
	await waitForModel(page)
	// The mock's 300 ms model load is not what any of these tests is about.
	await overrideCommand(page, 'load_model', 'ok')
}

test('active work is listed in the sidebar and not in a second strip', async ({ page }) => {
	await setup(page)
	await startFromFiles(page, ['/mock/documents/sample.mp3', '/mock/documents/interview.mp4'])

	await expect(sidebar(page).getByText('In progress', { exact: true })).toBeVisible()
	await expect(cancelButton(page, 'File-sample')).toBeVisible()
	await expect(cancelButton(page, 'File-interview')).toBeVisible()
	// The removed activity strip above the pane must not come back.
	await expect(page.getByText('Active transcriptions')).toHaveCount(0)
})

test('cancelling a queued entry leaves the running job alone', async ({ page }) => {
	await setup(page)
	await startFromFiles(page, ['/mock/documents/sample.mp3', '/mock/documents/interview.mp4'])
	// Wait until the first file is really running before touching the queued row.
	await expect(sidebar(page).getByText(/Transcribing\.\.\. \d+%/)).toBeVisible()
	// The in-progress row carries the run's model and language next to the progress.
	await expect(sidebar(page).getByText(/Transcribing\.\.\. \d+% · Medium · EN/)).toBeVisible()

	await cancelButton(page, 'File-interview').click()

	await expect(cancelButton(page, 'File-interview')).toHaveCount(0)
	// The running entry keeps its cancel control, and its run finishes.
	await expect(cancelButton(page, 'File-sample')).toBeVisible()
	await expect(savedRow(page, 'File-sample')).toBeVisible({ timeout: 20_000 })
	expect(await transcribedPaths(page)).toEqual(['/mock/documents/sample.mp3'])
})

test('New transcription keeps running and queued work, and it finishes', async ({ page }) => {
	await setup(page)
	await startFromFiles(page, ['/mock/documents/sample.mp3', '/mock/documents/interview.mp4'])
	await expect(cancelButton(page, 'File-sample')).toBeVisible()
	await expect(cancelButton(page, 'File-interview')).toBeVisible()

	// "New transcription" clears idle rows only, and shows the empty workspace.
	await sidebar(page).getByRole('button', { name: 'New transcription' }).click()
	await expect(page.getByRole('button', { name: 'Drop audio, video or a folder here' })).toBeVisible()
	await expect(cancelButton(page, 'File-sample')).toBeVisible()
	await expect(cancelButton(page, 'File-interview')).toBeVisible()

	// Both jobs survive the new session and land in the list.
	await expect(savedRow(page, 'File-sample')).toBeVisible({ timeout: 20_000 })
	await expect(savedRow(page, 'File-interview')).toBeVisible({ timeout: 20_000 })
	expect(await transcribedPaths(page)).toEqual(['/mock/documents/sample.mp3', '/mock/documents/interview.mp4'])
})

test('cancelling a batch after an earlier file finished plays no sound', async ({ page }) => {
	await recordMediaPlays(page)
	await setup(page)
	await startFromFiles(page, ['/mock/documents/sample.mp3', '/mock/documents/interview.mp4'])

	// The first file is saved and in the list; the second is still running.
	await expect(savedRow(page, 'File-sample')).toBeVisible({ timeout: 20_000 })
	await expect(cancelButton(page, 'File-interview')).toBeVisible()

	// "Cancel all": the run ends through an abort. Both the toolbar and the file rail offer it.
	await page.getByRole('button', { name: 'Cancel', exact: true }).first().click()
	await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(0)
	await expect(sidebar(page).getByText(/Transcribing\.\.\. \d+%/)).toHaveCount(0)

	expect(await mediaPlays(page)).toEqual([])
})

test('a run that finishes by itself plays the completion sound once', async ({ page }) => {
	await recordMediaPlays(page)
	await setup(page)
	await startFromFiles(page, ['/mock/documents/sample.mp3'])

	await expect(savedRow(page, 'File-sample')).toBeVisible({ timeout: 20_000 })
	await expect.poll(async () => (await mediaPlays(page)).length, { timeout: 10_000 }).toBeGreaterThan(0)
	expect(await mediaPlays(page)).toHaveLength(1)
})

import { expect, test, type Page } from '@playwright/test'
import { boot, overrideCommand, waitForCalls } from './helpers'

// A meeting outlives its transcriptions: deleting the last variant must leave the row in
// the recents list (marked "No transcript"), keep the audio, and leave the pane able to
// transcribe it again — which appends a fresh variant to the same meeting.

const sidebar = (page: Page) => page.locator('aside').filter({ has: page.getByRole('button', { name: 'New transcription' }) })

/** The recents row; a session row carries the same `title` while a run is in flight. */
const savedRow = (page: Page, name: string) =>
	sidebar(page)
		.locator('div.group')
		.filter({ has: page.locator(`button[title="${name}"]`) })
		.filter({ has: page.getByRole('button', { name: 'Transcript actions' }) })

/** Wait for the queue's first model path, then keep model loading out of the timing. */
async function setup(page: Page): Promise<void> {
	await boot(page)
	await waitForCalls(page, 'get_model_metadata')
	await overrideCommand(page, 'load_model', 'ok')
}

test('deleting the only variant keeps the meeting, and transcribing it again adds one back', async ({ page }) => {
	await setup(page)
	// One file through the main page's drop zone; the mock answers the dialog with it.
	await overrideCommand(page, 'plugin:dialog|open', ['/mock/documents/sample.mp3'])
	await page.getByRole('button', { name: 'Drop audio, video or a folder here' }).click()

	// Let it finish: the run leaves "In progress" and its meeting row appears in Recents.
	const row = savedRow(page, 'File-sample')
	await expect(row).toBeVisible({ timeout: 20_000 })
	await expect(sidebar(page).getByText('In progress', { exact: true })).toHaveCount(0)
	// Meetings are grouped under their day, newest first.
	const today = new Date()
	const dayLabel = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
	await expect(sidebar(page).getByText(dayLabel, { exact: true })).toBeVisible()

	// Open it from the recents list; the variant bar proves the saved meeting is on screen.
	await row.locator(`button[title="File-sample"]`).click()
	await expect(page.getByRole('combobox', { name: 'Versions' })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Delete variant' })).toBeVisible()
	// The saved record's text is on screen, not only its version entry.
	await expect(page.getByText('Welcome to Vibe running in browser mock mode.')).toBeVisible()

	// `@tauri-apps/plugin-dialog`'s ask() is a YesNo message dialog; the mock answers it here.
	await overrideCommand(page, 'plugin:dialog|message', 'Yes')
	// The mock dialog answers yes to the confirmation.
	await page.getByRole('button', { name: 'Delete variant' }).click()

	// The meeting row stays, marked as a recording without a transcript...
	await expect(row).toBeVisible()
	await expect(row.getByText('No transcript')).toBeVisible()
	// ...and the pane offers to transcribe the audio it still holds.
	await expect(page.getByRole('heading', { name: 'Recording ready' })).toBeVisible()
	const transcribe = page.getByRole('button', { name: 'Transcribe', exact: true })
	await expect(transcribe).toBeVisible()

	// A full round trip: the new run appends a variant to the same meeting.
	await transcribe.click()
	await expect(page.getByRole('combobox', { name: 'Versions' })).toBeVisible({ timeout: 20_000 })
	await expect(page.getByRole('button', { name: 'Delete variant' })).toBeVisible()
	await expect(page.getByText('Welcome to Vibe running in browser mock mode.')).toBeVisible()
	await expect(row).toBeVisible()
	await expect(row.getByText('No transcript')).toHaveCount(0)
})

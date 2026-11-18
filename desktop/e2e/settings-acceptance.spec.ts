import { expect, test } from '@playwright/test'
import { boot, emitMockEvent, goToSection, openSettings, settingsSurface } from './helpers'

// Acceptance checks on the settings surface: the model sections read top to bottom, the
// recording page carries the video controls, the AI connection only offers local
// providers, and a device that delivered no samples is named in a warning.

test('the model sections appear diarization, voice profiles, comparison, speech to text', async ({ page }) => {
	await boot(page)
	await openSettings(page)
	await goToSection(page, 'Models')

	const headings = await settingsSurface(page).getByRole('heading', { level: 3 }).allTextContents()
	const order = ['Diarization', 'Voice profiles', 'Compare models', 'Speech to text']
	const positions = order.map((heading) => headings.indexOf(heading))
	for (const [index, position] of positions.entries()) {
		expect(position, `${order[index]} is rendered`).toBeGreaterThanOrEqual(0)
	}
	expect(positions).toEqual([...positions].sort((a, b) => a - b))
})

test('recording settings carry the video encoder, quality, resolution and frame rate', async ({ page }) => {
	await boot(page)
	await openSettings(page)
	await goToSection(page, 'Recording')

	await expect(settingsSurface(page).getByRole('heading', { level: 3, name: 'Meeting video' })).toBeVisible()
	await expect(settingsSurface(page).getByLabel('Codec')).toBeVisible()
	// The mock advertises only the software encoder, so the quality control is the CRF field.
	await expect(settingsSurface(page).getByLabel('Quality (CRF)')).toBeVisible()
	await expect(settingsSurface(page).getByLabel('Resolution')).toBeVisible()
	await expect(settingsSurface(page).getByLabel('Frame rate')).toBeVisible()
})

test('the AI connection offers only local providers', async ({ page }) => {
	await boot(page)
	await openSettings(page)
	await goToSection(page, 'AI Assistant')

	// The section has a single provider picker, and it is the connection's platform.
	const platform = settingsSurface(page).getByRole('combobox')
	await expect(platform).toHaveCount(1)
	await platform.click()

	const options = page.getByRole('option')
	await expect(options).toHaveCount(2)
	await expect(options.nth(0)).toHaveText(/ollama/i)
	await expect(options.nth(1)).toHaveText(/OpenAI Compatible/i)
	await expect(page.getByText('Vibe connects only to AI services on this machine', { exact: false })).toBeVisible()
})

test('a silent capture device is named in a warning toast', async ({ page }) => {
	await boot(page)

	await emitMockEvent(page, 'record_device_silent', { name: 'Headphones (test)' })

	await expect(page.getByText('No audio arrived from Headphones (test).', { exact: false })).toBeVisible()
})

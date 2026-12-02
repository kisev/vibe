// @vitest-environment jsdom

import { act, cleanup, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as config from '~/lib/config'
import { CONFIG_KEYS } from '~/lib/config-keys'
import { deleteConfig, readConfig, usePersisted } from '~/lib/config-store'

/**
 * The support-model selections — the voice-activity detector, the diarization model and the
 * speaker-embedding model — are settings a transcript depends on, so each must survive a
 * restart like any other: persisted under its own config key, with the catalog default until
 * the user chooses. The provider's wiring is asserted statically (rendering the whole provider
 * needs the app's windows); the config layer's behaviour is exercised for real.
 */
const SELECTIONS = [
	{ name: 'vadModelId', defaultName: 'defaultVadModelId', key: CONFIG_KEYS.vadModelId, fallback: config.defaultVadModelId },
	{ name: 'diarizationModelId', defaultName: 'defaultDiarizationModelId', key: CONFIG_KEYS.diarizationModelId, fallback: config.defaultDiarizationModelId },
	{ name: 'embeddingModelId', defaultName: 'defaultEmbeddingModelId', key: CONFIG_KEYS.embeddingModelId, fallback: config.defaultEmbeddingModelId },
] as const

/** The three selections as the provider reads them, each with a control that chooses another entry. */
function Selections() {
	const [vadModelId, setVadModelId] = usePersisted<string>(CONFIG_KEYS.vadModelId, config.defaultVadModelId)
	const [diarizationModelId, setDiarizationModelId] = usePersisted<string>(CONFIG_KEYS.diarizationModelId, config.defaultDiarizationModelId)
	const [embeddingModelId, setEmbeddingModelId] = usePersisted<string>(CONFIG_KEYS.embeddingModelId, config.defaultEmbeddingModelId)
	const values = { vadModelId, diarizationModelId, embeddingModelId }
	const setters = { vadModelId: setVadModelId, diarizationModelId: setDiarizationModelId, embeddingModelId: setEmbeddingModelId }
	return (
		<>
			{SELECTIONS.map(({ name }) => (
				<div key={name}>
					<span aria-label={name}>{values[name]}</span>
					<button onClick={() => setters[name](`chosen-${name}`)}>choose {name}</button>
				</div>
			))}
		</>
	)
}

afterEach(() => {
	cleanup()
	for (const { key } of SELECTIONS) deleteConfig(key)
})

describe('support-model selections', () => {
	it('gives each selection its own persisted key', () => {
		const keys = SELECTIONS.map(({ key }) => key)
		expect(new Set(keys).size).toBe(SELECTIONS.length)
		for (const key of keys) expect(key).toMatch(/^[a-z]+\.[a-z][A-Za-z]+$/)
	})

	it('persists each selection through the config layer, not component state', () => {
		const provider = readFileSync(join(__dirname, 'preference.tsx'), 'utf8')
		for (const { name, defaultName } of SELECTIONS) {
			expect(provider).toContain(`usePersisted<string>(CONFIG_KEYS.${name}, config.${defaultName})`)
		}
	})

	it('starts every selection at the catalog default', () => {
		render(<Selections />)
		for (const { name, fallback } of SELECTIONS) expect(screen.getByLabelText(name).textContent).toBe(fallback)
		// The default VAD is the diarization model's own file, so a fresh install downloads it once.
		expect(config.defaultVadModelId).toBe('nemotron-3-vad')
	})

	it('brings the chosen entries back after a restart', () => {
		render(<Selections />)
		for (const { name } of SELECTIONS) {
			const button = screen.getByRole('button', { name: `choose ${name}` })
			act(() => button.click())
		}
		cleanup()

		// A restart: nothing of the first run's components survives, only the config file.
		render(<Selections />)
		for (const { name, key } of SELECTIONS) {
			expect(screen.getByLabelText(name).textContent).toBe(`chosen-${name}`)
			expect(readConfig<string>(key, 'missing')).toBe(`chosen-${name}`)
		}
	})
})

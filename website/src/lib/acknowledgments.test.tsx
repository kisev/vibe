// @vitest-environment jsdom
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { BrowserRouter, MemoryRouter, Route, Routes } from 'react-router-dom'
import Layout from '../components/Layout'
import Acknowledgments from '../pages/Acknowledgments'
import { clearAcknowledgmentsCache } from './acknowledgments'
import { m } from '../paraglide/messages.js'
import { setLocale } from '../paraglide/runtime.js'

// Node's disabled `localStorage` global shadows jsdom's in this environment, so give the
// tests a real in-memory Storage; the runtime treats it exactly like the browser's.
const memory = new Map<string, string>()
const memoryStorage = {
	get length() {
		return memory.size
	},
	clear: () => memory.clear(),
	getItem: (key: string) => memory.get(key) ?? null,
	key: (index: number) => [...memory.keys()][index] ?? null,
	removeItem: (key: string) => void memory.delete(key),
	setItem: (key: string, value: string) => void memory.set(key, String(value)),
} as unknown as Storage
Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage, configurable: true, writable: true })

const data = {
	cargo: [
		{ name: 'serde', version: '1.0.229', license: 'MIT OR Apache-2.0', url: 'https://github.com/serde-rs/serde' },
		{ name: 'tokio', version: '1.48.0', license: 'MIT', url: 'https://github.com/tokio-rs/tokio' },
	],
	npm: [{ name: 'react', version: '19.3.1', license: 'MIT', url: 'https://github.com/react/react' }],
	python: [{ name: 'httpx', version: '0.28.1', license: 'BSD-3-Clause', url: 'https://github.com/encode/httpx' }],
	models: [{ id: 'parakeet-unified-en-0.6b', name: 'Parakeet Unified English 0.6B', license: 'cc-by-4.0', url: 'https://huggingface.co/handy-computer/parakeet-unified-en-0.6b-gguf' }],
}

function respondWith(body: unknown, ok = true, status = 200) {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => ({ ok, status, json: async () => body })),
	)
}

/** The page reads the locale from the router, so it must render inside one even in a unit test. */
function renderAcknowledgments() {
	return render(createElement(MemoryRouter, null, createElement(Acknowledgments)))
}

beforeEach(() => {
	cleanup()
	// The response is shared, so each test starts from a fresh request.
	clearAcknowledgmentsCache()
	setLocale('en-US', { reload: false })
})

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
})

describe('Acknowledgments', () => {
	it('lists the original project, the dependencies and the models with their licenses', async () => {
		respondWith(data)

		renderAcknowledgments()

		expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Acknowledgments')
		expect((await screen.findByRole('link', { name: 'serde' })).getAttribute('href')).toBe('https://github.com/serde-rs/serde')
		expect(screen.getByText(m.creditUpstream({ project: 'Vibe', author: m.creditAuthor() }))).toBeTruthy()
		expect(screen.getByText('1.0.229 · MIT OR Apache-2.0')).toBeTruthy()
		expect(screen.getByText('19.3.1 · MIT')).toBeTruthy()
		expect(screen.getByText('0.28.1 · BSD-3-Clause')).toBeTruthy()
		expect(screen.getByText('· cc-by-4.0')).toBeTruthy()
	})

	it('says so when the acknowledgments cannot be loaded', async () => {
		respondWith(null, false, 500)

		renderAcknowledgments()

		expect((await screen.findByRole('alert')).textContent).toBe(m['acknowledgments-load-failed']())
	})

	it('treats malformed JSON as a failed load', async () => {
		respondWith({ cargo: 'not a list' })

		renderAcknowledgments()

		await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
	})

	it('is reachable from the footer credit, which links the same page the README links', async () => {
		respondWith(data)
		window.history.replaceState({}, '', '/vibe/')

		render(
			createElement(
				BrowserRouter,
				{ basename: '/vibe' },
				createElement(
					Routes,
					null,
					createElement(
						Route,
						{ element: createElement(Layout) },
						createElement(Route, { index: true, element: createElement('div') }),
						createElement(Route, { path: 'acknowledgments', element: createElement(Acknowledgments) }),
					),
				),
			),
		)

		const footer = screen.getByRole('contentinfo')
		const link = within(footer).getByRole('link', { name: m.acknowledgments() })
		expect(link.getAttribute('href')).toBe('/vibe/acknowledgments')
		fireEvent.click(link)

		expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Acknowledgments')
		expect(await screen.findByText('serde')).toBeTruthy()
	})
})

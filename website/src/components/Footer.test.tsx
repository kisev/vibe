// @vitest-environment jsdom
import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import Footer from './Footer'
import { sectionLinks } from '~/lib/nav'
import { m } from '../paraglide/messages.js'

// Node's disabled `localStorage` shadows jsdom's; paraglide reads it on import.
const memory = new Map<string, string>()
Object.defineProperty(globalThis, 'localStorage', {
	configurable: true,
	writable: true,
	value: {
		get length() {
			return memory.size
		},
		clear: () => memory.clear(),
		getItem: (key: string) => memory.get(key) ?? null,
		key: (index: number) => [...memory.keys()][index] ?? null,
		removeItem: (key: string) => void memory.delete(key),
		setItem: (key: string, value: string) => void memory.set(key, String(value)),
	} as unknown as Storage,
})

function renderFooter() {
	return render(createElement(MemoryRouter, null, createElement(Footer, { onOpenPrivacyPolicy: () => {} })))
}

afterEach(cleanup)

describe('footer', () => {
	it('keeps no site-section links', () => {
		renderFooter()

		const footer = screen.getByRole('contentinfo')
		for (const section of sectionLinks) {
			expect(within(footer).queryByRole('link', { name: section.label() }), section.key).toBeNull()
			expect(footer.querySelector(`a[href="${section.to}"]`), section.key).toBeNull()
		}
		expect(within(footer).queryByRole('link', { name: m.download() })).toBeNull()
	})

	it('keeps the licence, repository, contact and privacy controls', () => {
		renderFooter()

		const footer = screen.getByRole('contentinfo')
		expect(within(footer).getByRole('link', { name: m.license() }).getAttribute('href')).toContain('/blob/main/LICENSE')
		const repositories = within(footer).getAllByRole('link', { name: 'GitHub' })
		expect(repositories.some((link) => link.getAttribute('href') === 'https://github.com/kisev/vibe')).toBe(true)
		expect(within(footer).getByRole('link', { name: m.contact() }).getAttribute('href')).toBe('https://github.com/kisev/vibe/issues')
		expect(within(footer).getByRole('button', { name: m['privacy-policy']() })).toBeTruthy()
	})

	it('links the brief credit to the full acknowledgments page', () => {
		renderFooter()

		const footer = screen.getByRole('contentinfo')
		const link = within(footer).getByRole('link', { name: m.acknowledgments() })
		expect(link.getAttribute('href')).toBe('/acknowledgments')
	})
})

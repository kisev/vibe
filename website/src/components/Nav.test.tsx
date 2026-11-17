// @vitest-environment jsdom
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import Nav from './Nav'
import { sectionLinks } from '~/lib/nav'
import { m } from '../paraglide/messages.js'
import type { Locale } from '../paraglide/runtime.js'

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

function renderNav() {
	return render(
		createElement(
			MemoryRouter,
			null,
			createElement(Nav, {
				locale: 'en-US' as Locale,
				availableLocales: ['en-US'] as readonly Locale[],
				onLocaleChange: () => {},
			}),
		),
	)
}

beforeEach(() => {
	cleanup()
	localStorage.clear()
})

afterEach(cleanup)

describe('header navigation', () => {
	it('shows every section at desktop width and keeps the download entry', () => {
		renderNav()

		const desktop = within(screen.getByTestId('desktop-navigation'))
		for (const section of sectionLinks) {
			expect(desktop.getByRole('link', { name: section.label() }).getAttribute('href')).toBe(section.to)
		}
		expect(within(screen.getByRole('banner')).getByRole('link', { name: m.download() })).toBeTruthy()
		// The desktop list is the one hidden below `sm`; the collapsed menu takes over there.
		expect(screen.getByTestId('desktop-navigation').className).toContain('hidden')
		expect(screen.getByTestId('desktop-navigation').className).toContain('sm:flex')
	})

	it('keeps every section reachable from the collapsed menu at phone width', () => {
		renderNav()

		const trigger = screen.getByRole('button', { name: m.menu() })
		expect(trigger.getAttribute('aria-expanded')).toBe('false')
		expect(screen.queryByTestId('mobile-navigation')).toBeNull()

		fireEvent.click(trigger)

		expect(screen.getByRole('button', { name: m.close() }).getAttribute('aria-expanded')).toBe('true')
		const phone = within(screen.getByTestId('mobile-navigation'))
		for (const section of sectionLinks) {
			expect(phone.getByRole('link', { name: section.label() }).getAttribute('href')).toBe(section.to)
		}
		expect(phone.getByRole('link', { name: m.download() })).toBeTruthy()
	})

	it('closes the collapsed menu after a section is chosen', () => {
		renderNav()

		fireEvent.click(screen.getByRole('button', { name: m.menu() }))
		fireEvent.click(within(screen.getByTestId('mobile-navigation')).getAllByRole('link')[0])

		expect(screen.queryByTestId('mobile-navigation')).toBeNull()
	})
})

import localeRegistry from '../../../i18n/locales.json'
import type { Locale } from '../paraglide/runtime.js'

type MessageFunction = (params?: Record<string, unknown>) => unknown

export const supportedWebsiteLocales = localeRegistry.filter((locale) => locale.website).map(({ code }) => code)

/** The query parameter a shared link carries the chosen language in. */
export const websiteLocaleParam = 'lang'

export function isSupportedWebsiteLocale(value: string | null | undefined): value is Locale {
	return typeof value === 'string' && supportedWebsiteLocales.includes(value)
}

/** Reads a supported locale out of a URL search string; unsupported and empty values are ignored. */
export function localeFromSearch(search: string): Locale | undefined {
	const value = new URLSearchParams(search).get(websiteLocaleParam)
	return isSupportedWebsiteLocale(value) ? value : undefined
}

/**
 * The same URL with `?lang=` set, keeping every other search parameter and the
 * hash. Takes the origin from `base` so it can run without a live document.
 */
export function urlWithLocale(href: string, locale: Locale, base = 'http://localhost'): string {
	const url = new URL(href, base)
	url.searchParams.set(websiteLocaleParam, locale)
	return `${url.pathname}${url.search}${url.hash}`
}

/** Writes the chosen locale into the address bar without adding a history entry or reloading. */
export function writeLocaleToUrl(locale: Locale): void {
	if (typeof window === 'undefined') return
	window.history.replaceState(window.history.state, '', urlWithLocale(window.location.href, locale, window.location.origin))
}

export function safeTranslate(messages: Record<string, unknown>, key: string, fallback: string, params?: Record<string, unknown>) {
	const message = messages[key]
	return typeof message === 'function' ? String((message as MessageFunction)(params)) : fallback
}

const nativeNames = new Map<string, string>()

/**
 * A locale's name in its own language — the endonym a visitor recognizes even when the rest of
 * the page is in a language they cannot read. Falls back to the raw code: a structurally
 * invalid tag or an engine without `Intl.DisplayNames` must never break the header that
 * renders it. Memoized per code, so the two selector placements share one lookup table.
 */
export function nativeLanguageName(code: string): string {
	const cached = nativeNames.get(code)
	if (cached) return cached
	let name = code
	try {
		name = new Intl.DisplayNames([code], { type: 'language' }).of(code) ?? code
	} catch {
		/* the raw code is the honest label */
	}
	nativeNames.set(code, name)
	return name
}

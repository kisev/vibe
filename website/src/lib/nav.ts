import { m } from '../paraglide/messages.js'

/**
 * The site's sections, in header order. This is the only list of section links:
 * the header renders it at desktop width and inside its collapsed menu at phone
 * width, so adding a section never means editing the footer.
 */
export interface SectionLink {
	key: string
	to: string
	label: () => string
}

export const sectionLinks: readonly SectionLink[] = [
	{ key: 'features', to: '/features', label: m.features },
	{ key: 'docs', to: '/docs', label: m.documentation },
	{ key: 'changelog', to: '/changelog', label: m.changelog },
	{ key: 'roadmap', to: '/roadmap', label: m.roadmap },
	{ key: 'development', to: '/development', label: m.development },
]

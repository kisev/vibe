import { defineConfig, searchForWorkspaceRoot } from 'vite'
import { paraglideVitePlugin } from '@inlang/paraglide-js'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'path'
import { productionBase } from './src/lib/siteBase.js'

// The site is published at one base, the release site's. It is a build input, so
// the bundle never needs a runtime switch for where it lives.
const siteBase = productionBase

export default defineConfig({
	plugins: [
		paraglideVitePlugin({
			project: './project.inlang',
			outdir: './src/paraglide',
			emitTsDeclarations: true,
			strategy: ['localStorage', 'preferredLanguage', 'baseLocale'],
		}),
		react(),
		tailwindcss(),
	],
	base: siteBase,
	server: {
		fs: {
			// Docs and changelog translations live in ../i18n and load lazily; without this the dev server refuses to transform them.
			allow: [searchForWorkspaceRoot(process.cwd()), path.resolve(import.meta.dirname, '../i18n')],
		},
	},
	resolve: {
		alias: {
			'~': path.resolve(import.meta.dirname, './src'),
		},
	},
})

import { useState } from 'react'
import { m } from '../paraglide/messages.js'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Button } from '~/components/ui/button'
import Logo from '~/icons/Logo'
import type { Locale } from '../paraglide/runtime.js'
import LanguageSelector from './LanguageSelector'
import { requestDownloadWhenReady } from '~/lib/download-intent'
import { sectionLinks } from '~/lib/nav'
import { Menu, Moon, Sun, X } from 'lucide-react'

interface NavProps {
	locale: Locale
	availableLocales: readonly Locale[]
	onLocaleChange: (locale: Locale) => void
}

const linkClass = 'rounded-full px-3 py-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground'

export default function Nav({ locale, availableLocales, onLocaleChange }: NavProps) {
	const navigate = useNavigate()
	const location = useLocation()
	const [menuOpen, setMenuOpen] = useState(false)

	function onDownloadClick(event: React.MouseEvent<HTMLAnchorElement>) {
		event.preventDefault()
		setMenuOpen(false)
		if (location.pathname !== '/') navigate('/')
		requestDownloadWhenReady()
	}

	return (
		<header className="sticky top-0 z-50 border-b border-border bg-background/80 backdrop-blur-xl">
			<div className="site-container flex h-16 items-center gap-6">
				<Link to="/" aria-label={m.home()} className="flex items-center gap-2.5 text-foreground transition-opacity hover:opacity-80">
					<Logo className="size-7" />
					<span className="text-[17px] font-semibold tracking-[-0.03em]">Vibe</span>
				</Link>

				{/* Every section lives here at desktop width; the same list feeds the phone menu below. */}
				<nav aria-label={m.navigation()} data-testid="desktop-navigation" className="hidden items-center sm:flex">
					{sectionLinks.map((section) => (
						<Link key={section.key} to={section.to} className={linkClass}>
							{section.label()}
						</Link>
					))}
				</nav>

				<ul className="ms-auto flex items-center gap-2 sm:gap-4">
					{import.meta.env.DEV && (
						<button
							type="button"
							aria-label={m['toggle-theme-dev']()}
							onClick={() => document.documentElement.classList.toggle('dark')}
							className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
							<Sun className="size-4 dark:hidden" />
							<Moon className="hidden size-4 dark:block" />
						</button>
					)}
					{/* The same selector at both breakpoints; only the parent's classes decide which slot shows it. */}
					<LanguageSelector placement="mobile" className="sm:hidden" locale={locale} availableLocales={availableLocales} onLocaleChange={onLocaleChange} />
					<LanguageSelector placement="desktop" className="hidden sm:block" locale={locale} availableLocales={availableLocales} onLocaleChange={onLocaleChange} />
					<li>
						<Button size="sm" asChild>
							<a href="#download" onClick={onDownloadClick}>
								{m.download()}
							</a>
						</Button>
					</li>
					<li className="sm:hidden">
						{/* Below `sm` the section links collapse here instead of disappearing. */}
						<button
							type="button"
							aria-label={menuOpen ? m.close() : m.menu()}
							aria-expanded={menuOpen}
							aria-controls="mobile-navigation"
							onClick={() => setMenuOpen((value) => !value)}
							className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
							{menuOpen ? <X className="size-4" /> : <Menu className="size-4" />}
						</button>
					</li>
				</ul>
			</div>

			{menuOpen && (
				<nav
					id="mobile-navigation"
					aria-label={m.navigation()}
					data-testid="mobile-navigation"
					className="border-t border-border bg-background sm:hidden">
					<ul className="site-container flex flex-col py-3">
						{sectionLinks.map((section) => (
							<li key={section.key}>
								<Link
									to={section.to}
									onClick={() => setMenuOpen(false)}
									className="block rounded-lg px-3 py-2.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
									{section.label()}
								</Link>
							</li>
						))}
						<li>
							<a
								href="#download"
								onClick={onDownloadClick}
								className="block rounded-lg px-3 py-2.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
								{m.download()}
							</a>
						</li>
					</ul>
				</nav>
			)}
		</header>
	)
}

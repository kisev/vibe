import { m } from '../paraglide/messages.js'
import { Link } from 'react-router-dom'
import { githubIssuesURL, githubRepoURL, upstreamAuthorURL, upstreamRepoURL } from '~/lib/site'
import Github from '~/icons/Github'
import Logo from '~/icons/Logo'

interface FooterProps {
	onOpenPrivacyPolicy: () => void
}

const linkClass = 'text-sm text-start text-muted-foreground transition-colors hover:text-foreground'
const iconClass =
	'inline-flex size-9 items-center justify-center rounded-full border border-border text-muted-foreground transition-colors hover:bg-accent hover:text-foreground'

/**
 * Site sections live in the header, so the footer holds only the things that are
 * not navigation: the licence, the repository, contact and the privacy policy.
 */
export default function Footer({ onOpenPrivacyPolicy }: FooterProps) {
	return (
		<footer className="mt-24 border-t border-border">
			<div className="site-container flex flex-col gap-10 py-12 md:flex-row md:items-start md:justify-between md:gap-16">
				{/* Brand + tagline + social */}
				<div className="flex flex-col items-start gap-4">
					<Link to="/" className="flex items-center gap-2.5 text-foreground transition-opacity hover:opacity-80">
						<Logo className="size-6" />
						<span className="text-[15px] font-semibold tracking-[-0.03em]">Vibe</span>
					</Link>
					<p className="max-w-[36ch] text-start text-sm text-muted-foreground">{m.title()}</p>
					<p className="max-w-[36ch] text-start text-xs text-muted-foreground">
						{m.creditUpstream({ project: 'Vibe', author: m.creditAuthor() })}
					</p>
					{/* The brief credit's links: the full acknowledgments, then the original project and its author. */}
					<div className="flex items-center gap-3 text-xs">
						<Link to="/acknowledgments" className="underline hover:text-foreground">
							{m.acknowledgments()}
						</Link>
						<a className="underline hover:text-foreground" href={upstreamRepoURL} target="_blank" rel="noreferrer">
							Vibe
						</a>
						<a className="underline hover:text-foreground" href={upstreamAuthorURL} target="_blank" rel="noreferrer">
							{m.creditAuthor()}
						</a>
					</div>
					<div className="flex items-center gap-2">
						<a className={iconClass} href={githubRepoURL} target="_blank" rel="noreferrer" aria-label="GitHub">
							<Github width="16" height="16" />
						</a>
					</div>
					<p className="mt-2 text-xs text-muted-foreground" dir="ltr">
						© {new Date().getFullYear()} Vibe
					</p>
				</div>

				{/* Licence, repository, contact and privacy — never the site's sections. */}
				<nav aria-label={m.navigation()} className="flex flex-wrap gap-x-10 gap-y-4 md:gap-x-16">
					<div className="flex flex-col items-start gap-3">
						<a className={linkClass} href={`${githubRepoURL}/blob/main/LICENSE`} target="_blank" rel="noreferrer">
							{m.license()}
						</a>
						<a className={linkClass} href={githubRepoURL} target="_blank" rel="noreferrer">
							GitHub
						</a>
						<a className={linkClass} href={githubIssuesURL} target="_blank" rel="noreferrer">
							{m.contact()}
						</a>
						<button className={linkClass} onClick={onOpenPrivacyPolicy}>
							{m['privacy-policy']()}
						</button>
					</div>
				</nav>
			</div>
		</footer>
	)
}

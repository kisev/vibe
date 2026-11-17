import { m } from '~/paraglide/messages.js'
import { developmentLinks } from '~/lib/site'

/**
 * The dev channel, read on GitHub. Nothing here is built into this site, so a
 * change pushed to `dev` is visible the moment it lands.
 */
const copy: Record<
	(typeof developmentLinks)[number]['key'],
	{ title: () => string; description: () => string }
> = {
	changelog: { title: m['development-changelog-title'], description: m['development-changelog-description'] },
	changes: { title: m['development-openspec-title'], description: m['development-openspec-description'] },
	manifest: { title: m['development-manifest-title'], description: m['development-manifest-description'] },
	commits: { title: m['development-commits-title'], description: m['development-commits-description'] },
}

export default function Development() {
	return (
		<main className="mx-auto w-full max-w-[1065px] px-5 pb-24 pt-14 lg:pt-20">
			<header className="max-w-[52ch]">
				<p className="eyebrow">{m['development-eyebrow']()}</p>
				<h1 className="mt-5 text-[2.25rem] font-semibold leading-[1.05] tracking-[-0.035em] text-foreground lg:text-[3rem]">{m.development()}</h1>
				<p className="mt-5 text-[17px] leading-8 text-muted-foreground">{m['development-description']()}</p>
			</header>

			<ul className="mt-14 grid grid-cols-1 gap-5 md:grid-cols-2 lg:gap-6">
				{developmentLinks.map((link) => {
					const entry = copy[link.key]
					return (
						<li key={link.key} className="flex h-full flex-col">
							<a
								href={link.href}
								target="_blank"
								rel="noreferrer"
								className="flex h-full flex-col gap-2.5 rounded-2xl border border-border/70 bg-card p-6 text-start shadow-xs transition-colors hover:border-border hover:bg-accent/40 sm:p-7">
								<h2 className="text-[17px] font-semibold leading-snug tracking-[-0.015em] text-foreground">{entry.title()}</h2>
								<p className="text-[14.5px] leading-[1.65] text-muted-foreground">{entry.description()}</p>
							</a>
						</li>
					)
				})}
			</ul>

			<p className="mt-10 max-w-[60ch] text-[13.5px] leading-6 text-muted-foreground">{m['development-note']()}</p>
		</main>
	)
}

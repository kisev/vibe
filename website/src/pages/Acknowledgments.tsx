import { useEffect, useState } from 'react'
import { loadAcknowledgments, type AcknowledgedModel, type AcknowledgedPackage, type Acknowledgments } from '~/lib/acknowledgments'
import { m } from '~/paraglide/messages.js'
import { upstreamAuthorURL, upstreamRepoURL } from '~/lib/site'

/**
 * The full credit the brief footer line points at: the original project, every
 * dependency and every model, each linked to its upstream home. The data is
 * generated, never hand-kept, and the page credits without soliciting.
 */

const linkClass = 'underline underline-offset-2 transition-colors hover:text-foreground'
const listClass = 'mt-6 text-sm sm:columns-2 lg:columns-3 lg:gap-10'

function PackageList({ entries }: { entries: AcknowledgedPackage[] }) {
	return (
		<ul className={listClass}>
			{entries.map((entry) => (
				<li key={`${entry.name}@${entry.version}`} className="mb-2.5 break-inside-avoid">
					<a href={entry.url} target="_blank" rel="noreferrer" className={linkClass}>
						{entry.name}
					</a>
					<span className="text-muted-foreground">
						{' '}
						{entry.version} · {entry.license || '—'}
					</span>
				</li>
			))}
		</ul>
	)
}

function ModelList({ entries }: { entries: AcknowledgedModel[] }) {
	return (
		<ul className={listClass}>
			{entries.map((entry) => (
				<li key={entry.id} className="mb-2.5 break-inside-avoid">
					<a href={entry.url} target="_blank" rel="noreferrer" className={linkClass}>
						{entry.name}
					</a>
					<span className="text-muted-foreground"> · {entry.license || '—'}</span>
				</li>
			))}
		</ul>
	)
}

function SectionHeading({ title, count }: { title: string; count: number }) {
	return (
		<h2 className="text-[1.375rem] font-semibold leading-snug tracking-[-0.015em] text-foreground">
			{title} <span className="text-sm font-normal text-muted-foreground">({count})</span>
		</h2>
	)
}

export default function Acknowledgments() {
	const [data, setData] = useState<Acknowledgments | null>(null)
	const [failed, setFailed] = useState(false)

	useEffect(() => {
		let live = true
		setData(null)
		setFailed(false)
		loadAcknowledgments()
			.then((loaded) => {
				if (live) setData(loaded)
			})
			.catch((error: unknown) => {
				if (!live) return
				console.error(error)
				setFailed(true)
			})
		return () => {
			live = false
		}
	}, [])

	return (
		<main className="mx-auto w-full max-w-[1065px] px-5 pb-24 pt-14 lg:pt-20">
			<header className="max-w-[52ch]">
				<p className="eyebrow">{m['acknowledgments-eyebrow']()}</p>
				<h1 className="mt-5 text-[2.25rem] font-semibold leading-[1.05] tracking-[-0.035em] text-foreground lg:text-[3rem]">{m.acknowledgments()}</h1>
				<p className="mt-5 text-[17px] leading-8 text-muted-foreground">{m['acknowledgments-description']()}</p>
				<p className="mt-3 text-[13.5px] leading-6 text-muted-foreground">{m['acknowledgments-note']()}</p>
			</header>

			{/* Holds the page's height while the data loads, so the footer does not jump up and back. */}
			{data === null && !failed && <div className="mt-14 min-h-[60vh]" aria-hidden="true" />}

			{failed && (
				<p role="alert" className="mt-14 rounded-2xl border border-border/70 bg-card p-6 text-sm text-muted-foreground">
					{m['acknowledgments-load-failed']()}
				</p>
			)}

			{data && (
				<>
					<section className="mt-14">
						<h2 className="text-[1.375rem] font-semibold leading-snug tracking-[-0.015em] text-foreground">
							{m['acknowledgments-upstream']()}
						</h2>
						<p className="mt-4 max-w-[60ch] text-[15px] leading-7 text-muted-foreground">
							{m.creditUpstream({ project: 'Vibe', author: m.creditAuthor() })}
						</p>
						<div className="mt-3 flex items-center gap-4 text-sm">
							<a href={upstreamRepoURL} target="_blank" rel="noreferrer" className={linkClass}>
								Vibe
							</a>
							<a href={upstreamAuthorURL} target="_blank" rel="noreferrer" className={linkClass}>
								{m.creditAuthor()}
							</a>
						</div>
					</section>

					<section className="mt-14">
						<SectionHeading title={m['acknowledgments-rust']()} count={data.cargo.length} />
						<PackageList entries={data.cargo} />
					</section>

					<section className="mt-14">
						<SectionHeading title={m['acknowledgments-javascript']()} count={data.npm.length} />
						<PackageList entries={data.npm} />
					</section>

					<section className="mt-14">
						<SectionHeading title={m['acknowledgments-python']()} count={data.python.length} />
						<PackageList entries={data.python} />
					</section>

					<section className="mt-14">
						<SectionHeading title={m['acknowledgments-models']()} count={data.models.length} />
						<ModelList entries={data.models} />
					</section>
				</>
			)}
		</main>
	)
}

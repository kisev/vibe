import { Loader2, X } from 'lucide-react'
import { m } from '~/paraglide/messages.js'
import { getModelDisplayName } from '~/lib/model'
import { cn } from '~/lib/style'
import { usePreferenceProvider } from '~/providers/preference'
import type { Job } from '../hooks/use-transcribe-queue'
import { useSession } from '../session'

function basename(path: string) {
	return path.split(/[/\\]/).pop() ?? path
}

/**
 * The persistent activity surface: every running and queued transcription stays reachable and
 * keeps its progress visible no matter which meeting is open. Selecting an entry opens that job;
 * the cancel control removes only that entry, not the whole queue.
 */
export default function ActivityDock() {
	const { queue } = useSession()
	const preference = usePreferenceProvider()
	const active = queue.jobs.filter((job) => job.status === 'running' || job.status === 'queued')
	if (active.length === 0) return null

	function modelName(job: Job) {
		const path = job.runModelPath ?? preference.modelPath
		if (!path) return m.selectModel()
		return preference.modelDisplayNames[path] ?? getModelDisplayName(basename(path))
	}

	function language(job: Job) {
		const value = job.runLanguage ?? preference.modelOptions.lang
		return value ? value.toUpperCase() : null
	}

	return (
		<section aria-label={m.activityTitle()} className="mx-4 mt-3 shrink-0 rounded-xl border border-border bg-muted/40 px-3 py-2">
			<div className="flex items-center gap-2 px-1 pb-1.5">
				<Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
				<p className="text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
					{m.activityTitle()} · {active.length}
				</p>
			</div>

			<ul className="max-h-40 space-y-1 overflow-y-auto">
				{active.map((job) => {
					const name = job.meeting?.name ?? job.name
					const selected = job.id === queue.selectedId
					const running = job.status === 'running'
					const progress = Math.max(0, Math.min(100, Math.round(job.progress)))
					return (
						<li key={job.id}>
							<div
								className={cn(
									'flex items-center gap-2 rounded-lg px-2 py-1.5 transition-colors duration-150',
									selected ? 'bg-background/70' : 'hover:bg-background/40',
								)}>
								<button
									type="button"
									onClick={() => queue.selectJob(job.id)}
									aria-label={m.activityOpenJob({ name })}
									className="min-w-0 flex-1 cursor-pointer text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70">
									<span className="flex min-w-0 items-center gap-2">
										<span className="truncate text-[13px] font-medium text-foreground">{name}</span>
										<span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
											{running ? `${m.transcribing()} ${progress}%` : m.queued()}
										</span>
									</span>
									<span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
										<span className="truncate">
											{modelName(job)}
											{language(job) ? ` · ${language(job)}` : ''}
										</span>
									</span>
									{running && (
										<span
											role="progressbar"
											aria-label={name}
											aria-valuemin={0}
											aria-valuemax={100}
											aria-valuenow={progress}
											className="mt-1 flex h-[3px] w-full overflow-hidden rounded-full bg-muted-foreground/15">
											<span className="h-full rounded-full bg-primary/70 transition-[width] duration-300" style={{ width: `${Math.max(2, progress)}%` }} />
										</span>
									)}
								</button>
								<button
									type="button"
									onClick={() => queue.cancelJob(job.id)}
									aria-label={`${m.cancel()} ${name}`}
									title={m.cancel()}
									className="shrink-0 cursor-pointer rounded-full p-1 text-muted-foreground transition-colors duration-150 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70">
									<X className="h-3.5 w-3.5" />
								</button>
							</div>
						</li>
					)
				})}
			</ul>
		</section>
	)
}

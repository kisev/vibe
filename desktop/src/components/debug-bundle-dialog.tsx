import { m } from '~/paraglide/messages.js'
import { Button } from '~/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { Spinner } from '~/components/ui/spinner'

/**
 * Lists the archive contents before anything is written. The person sees exactly what they are
 * about to create, and the archive never leaves the machine on its own.
 */
export function DebugBundleDialog({
	contents,
	creating,
	onClose,
	onCreate,
}: {
	contents: string[] | null
	creating: boolean
	onClose: () => void
	onCreate: () => void
}) {
	return (
		<Dialog open={contents !== null} onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-w-lg">
				<DialogHeader>
					<DialogTitle>{m.debugBundle()}</DialogTitle>
					<DialogDescription>{m.debugBundleInfo()}</DialogDescription>
				</DialogHeader>
				<p className="text-sm font-medium text-foreground">{m.debugBundleContents()}</p>
				<ul className="space-y-1 text-[12px] text-muted-foreground">
					{contents?.map((line) => (
						<li key={line} className="flex gap-2">
							<span aria-hidden="true">•</span>
							<span>{line}</span>
						</li>
					))}
				</ul>
				<DialogFooter className="gap-2">
					<Button variant="outline" onClick={onClose} disabled={creating}>
						{m.cancel()}
					</Button>
					<Button onClick={onCreate} disabled={creating}>
						{creating ? <Spinner className="h-4 w-4" /> : m.debugBundleCreate()}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	)
}

import { openUrl } from '@tauri-apps/plugin-opener'
import { m } from '~/paraglide/messages.js'
import { Button } from '~/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { Textarea } from '~/components/ui/textarea'
import type { IssueReport } from '~/lib/app'

/**
 * The exact issue body, shown before the browser opens. The report is built in Rust, so what the
 * person reads here is what GitHub receives; the dialog is the consent gate.
 */
export function ReportPreview({ report, onClose }: { report: IssueReport | null; onClose: () => void }) {
	return (
		<Dialog open={report !== null} onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="flex h-[85vh] w-[min(96vw,1100px)] max-w-none flex-col gap-3">
				<DialogHeader>
					<DialogTitle>{m.reportPreviewTitle()}</DialogTitle>
					<DialogDescription>{m.reportPreviewBody()}</DialogDescription>
				</DialogHeader>
				{report && <p className="break-words text-sm font-medium text-foreground">{report.title}</p>}
				<Textarea readOnly value={report?.body ?? ''} className="min-h-0 flex-1 resize-none font-mono text-[12px]" dir="ltr" />
				<DialogFooter className="gap-2">
					<Button variant="outline" onClick={onClose}>
						{m.cancel()}
					</Button>
					<Button
						onClick={() => {
							if (!report) return
							void openUrl(report.url)
							onClose()
						}}>
						{m.reportOpen()}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	)
}

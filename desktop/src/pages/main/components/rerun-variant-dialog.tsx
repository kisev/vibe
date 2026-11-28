import { useEffect, useState } from 'react'
import { m } from '~/paraglide/messages.js'
import { Button } from '~/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { Input } from '~/components/ui/input'
import { Label } from '~/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { Switch } from '~/components/ui/switch'
import { getModelDisplayName, listInstalledModels, type InstalledModel } from '~/lib/model'
import { basename } from '~/lib/path'
import { usePreferenceProvider } from '~/providers/preference'

export interface RerunChoices {
	modelPath: string | null
	language: string
	options?: Record<string, unknown>
}

/**
 * Re-running a meeting is usually "the same audio, another model or language". The dialog keeps
 * those choices local to this run; the meeting's existing variants are untouched.
 */
export default function RerunVariantDialog({
	open,
	onOpenChange,
	name,
	defaultLanguage,
	onConfirm,
}: {
	open: boolean
	onOpenChange: (open: boolean) => void
	name: string
	defaultLanguage?: string
	onConfirm: (choices: RerunChoices) => void
}) {
	const preference = usePreferenceProvider()
	const [models, setModels] = useState<InstalledModel[]>([])
	const [modelPath, setModelPath] = useState<string>('')
	const [language, setLanguage] = useState(defaultLanguage ?? preference.modelOptions.lang)
	const [translate, setTranslate] = useState(false)

	useEffect(() => {
		if (!open) return
		setLanguage(defaultLanguage ?? preference.modelOptions.lang)
		setModelPath(preference.modelPath ?? '')
		let cancelled = false
		void listInstalledModels()
			.then((installed) => {
				if (cancelled) return
				const usable = installed.filter((model) => model.valid)
				setModels(usable)
				if (!usable.some((model) => model.path === preference.modelPath)) setModelPath(usable[0]?.path ?? '')
			})
			.catch((error) => console.error('failed to list models for a re-run:', error))
		return () => {
			cancelled = true
		}
	}, [open, defaultLanguage, preference.modelOptions.lang, preference.modelPath])

	function modelLabel(path: string) {
		return preference.modelDisplayNames[path] ?? getModelDisplayName(basename(path))
	}

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="max-w-md rounded-2xl border-border/60 bg-card/95 p-6 shadow-xl">
				<DialogHeader>
					<DialogTitle className="text-lg font-semibold">{m.rerunMeetingTitle()}</DialogTitle>
					<DialogDescription className="truncate" title={name}>
						{name}
					</DialogDescription>
				</DialogHeader>

				<div className="space-y-4 pt-2">
					<div className="space-y-2">
						<Label>{m.variantModel()}</Label>
						{models.length === 0 ? (
							<p className="text-sm text-muted-foreground">{m.selectModel()}</p>
						) : (
							<Select value={modelPath} onValueChange={setModelPath}>
								<SelectTrigger aria-label={m.variantModel()}>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{models.map((model) => (
										<SelectItem key={model.path} value={model.path}>
											{modelLabel(model.path)}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						)}
					</div>

					<div className="space-y-2">
						<Label htmlFor="variant-language">{m.variantLanguage()}</Label>
						<Input
							id="variant-language"
							value={language}
							onChange={(event) => setLanguage(event.target.value)}
							autoComplete="off"
							autoCorrect="off"
							autoCapitalize="none"
							spellCheck={false}
						/>
					</div>

					<div className="flex items-center justify-between gap-4">
						<span className="text-sm text-foreground">{m.translateToEnglish()}</span>
						<Switch checked={translate} onCheckedChange={setTranslate} />
					</div>

					<div className="flex justify-end gap-2 pt-1">
						<Button variant="ghost" onClick={() => onOpenChange(false)}>
							{m.cancel()}
						</Button>
						<Button
							disabled={!modelPath || !language.trim()}
							onClick={() => {
								onOpenChange(false)
								onConfirm({ modelPath, language: language.trim(), options: translate ? { translate: true } : undefined })
							}}>
							{m.runVariant()}
						</Button>
					</div>
				</div>
			</DialogContent>
		</Dialog>
	)
}

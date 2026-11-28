import { Trash2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { m } from '~/paraglide/messages.js'
import NumberField from '~/components/number-field'
import { Button } from '~/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { Input } from '~/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { Spinner } from '~/components/ui/spinner'
import { Switch } from '~/components/ui/switch'
import { errorMessage } from '~/lib/errors'
import { normalizeThresholds } from '~/lib/speaker-matching'
import { deleteProfile, mergeProfiles, renameProfile, type SpeakerProfile, type SpeakerProfilesFile } from '~/lib/speaker-profiles'
import { useSpeakerProfiles } from '~/lib/use-speaker-profiles'
import { rowControlClass, SettingsGroup, SettingsRow, type SettingsViewModel } from './shared'

function lastHeard(profile: SpeakerProfile): string | null {
	const newest = profile.samples.reduce((latest, sample) => {
		const time = Date.parse(sample.recordedAt)
		return Number.isFinite(time) && time > latest ? time : latest
	}, 0)
	return newest > 0 ? new Date(newest).toLocaleDateString() : null
}

/**
 * The dedicated voice-profiles section: the voice-memory switch, the two
 * confidence thresholds, and every profile with its recordings, rename, merge
 * and delete. Profiles live only on this device; nothing here leaves it.
 */
export function SpeakerProfilesSection({ vm }: { vm: SettingsViewModel }) {
	const preference = vm.preference
	const { profiles, loading, mutate } = useSpeakerProfiles()
	const [drafts, setDrafts] = useState<Record<string, string>>({})
	const [mergeTargets, setMergeTargets] = useState<Record<string, string>>({})
	const [deleting, setDeleting] = useState<SpeakerProfile | null>(null)

	// A failed disk write must not leave the screen ahead of the file, and an unhandled rejection
	// is silent: every mutation reports through the same toast as the model downloads.
	const run = (change: (current: SpeakerProfilesFile) => SpeakerProfilesFile) => {
		void mutate(change).catch((error) => toast.error(errorMessage(error)))
	}

	const thresholds = normalizeThresholds({ autoNameAt: preference.autoNameAt, askAt: preference.askAt })
	const setAuto = (value: number) => {
		const next = normalizeThresholds({ autoNameAt: value, askAt: preference.askAt })
		preference.setAutoNameAt(next.autoNameAt)
		preference.setAskAt(next.askAt)
	}
	const setAsk = (value: number) => {
		const next = normalizeThresholds({ autoNameAt: preference.autoNameAt, askAt: value })
		preference.setAskAt(next.askAt)
	}

	return (
		<div className="space-y-6">
			<SettingsGroup title={m.voiceProfiles()} description={m.voiceProfilesDescription()}>
				<SettingsRow label={m.voiceMemoryEnabled()} hint={m.voiceMemoryEnabledInfo()} description={m.voiceMemoryEnabledExplanation()}>
					<Switch checked={preference.voiceMemoryEnabled} onCheckedChange={preference.setVoiceMemoryEnabled} />
				</SettingsRow>
				<SettingsRow label={m.speakerAutoNameAt()} hint={m.speakerAutoNameAtInfo()} description={m.speakerAutoNameAtExplanation()}>
					<NumberField value={thresholds.autoNameAt} min={0} max={100} step={5} suffix="%" aria-label={m.speakerAutoNameAt()} onChange={setAuto} />
				</SettingsRow>
				<SettingsRow label={m.speakerAskAt()} hint={m.speakerAskAtInfo()} description={m.speakerAskAtExplanation()}>
					<NumberField
						value={thresholds.askAt}
						min={0}
						max={thresholds.autoNameAt}
						step={5}
						suffix="%"
						aria-label={m.speakerAskAt()}
						onChange={setAsk}
					/>
				</SettingsRow>
				<SettingsRow label={m.speakerBandsInfo()} />
			</SettingsGroup>

			<SettingsGroup title={m.voiceProfiles()} description={`${m.voiceProfilesNoAudioInfo()} ${m.voiceProfilesMergeInfo()}`}>
				{loading ? (
					<div className="flex items-center justify-center px-4 py-6">
						<Spinner />
					</div>
				) : profiles.length === 0 ? (
					<p className="px-4 py-6 text-sm text-muted-foreground">{m.voiceProfilesEmpty()}</p>
				) : (
					profiles.map((profile) => {
						const others = profiles.filter((candidate) => candidate.id !== profile.id)
						const draft = drafts[profile.id] ?? profile.name
						const storedTarget = mergeTargets[profile.id]
						const target = storedTarget && others.some((candidate) => candidate.id === storedTarget) ? storedTarget : (others[0]?.id ?? '')
						const heard = lastHeard(profile)
						return (
							<div key={profile.id} data-profile={profile.id} className="space-y-2 px-4 py-3">
								<div className="flex items-start justify-between gap-3">
									<div className="min-w-0">
										<p className="truncate text-sm font-medium text-foreground">{profile.name}</p>
										<p className="text-xs text-muted-foreground">
											{m.voiceProfilesRecordings({ count: String(profile.samples.length) })}
											{heard ? ` · ${m.voiceProfileLastHeard({ date: heard })}` : ''}
										</p>
									</div>
									<Button
										type="button"
										variant="ghost"
										size="iconSm"
										className="h-7 w-7 rounded-full text-muted-foreground hover:text-destructive"
										aria-label={m.voiceProfileDelete()}
										title={m.voiceProfileDelete()}
										onClick={() => setDeleting(profile)}>
										<Trash2 className="h-3.5 w-3.5" />
									</Button>
								</div>
								<div className="flex flex-wrap items-center gap-1.5">
									<Input
										value={draft}
										aria-label={m.voiceProfileRename()}
										className={`${rowControlClass} h-8 max-w-48`}
										onChange={(event) => setDrafts({ ...drafts, [profile.id]: event.target.value.slice(0, 64) })}
									/>
									<Button
										type="button"
										size="sm"
										variant="secondary"
										disabled={!draft.trim() || draft.trim() === profile.name}
										onClick={() => run((file) => renameProfile(file, profile.id, draft))}>
										{m.save()}
									</Button>
									{others.length > 0 && (
										<>
											<Select value={target} onValueChange={(value) => setMergeTargets({ ...mergeTargets, [profile.id]: value })}>
												<SelectTrigger className="h-8 w-36 rounded-lg text-[12px]" aria-label={m.voiceProfileMerge()}>
													<SelectValue placeholder={m.voiceProfileMerge()} />
												</SelectTrigger>
												<SelectContent>
													{others.map((candidate) => (
														<SelectItem key={candidate.id} value={candidate.id}>
															{candidate.name}
														</SelectItem>
													))}
												</SelectContent>
											</Select>
											<Button
												type="button"
												size="sm"
												variant="outline"
												disabled={!target}
												onClick={() => run((file) => mergeProfiles(file, target, profile.id))}>
												{m.voiceProfileMergeAction()}
											</Button>
										</>
									)}
								</div>
							</div>
						)
					})
				)}
			</SettingsGroup>

			<Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
				<DialogContent className="max-w-md rounded-3xl p-6">
					<DialogHeader>
						<DialogTitle>{m.voiceProfileDelete()}</DialogTitle>
						<DialogDescription>{deleting ? m.voiceProfileDeleteConfirm({ name: deleting.name }) : ''}</DialogDescription>
					</DialogHeader>
					<DialogFooter className="gap-2">
						<Button variant="outline" onClick={() => setDeleting(null)}>
							{m.cancel()}
						</Button>
						<Button
							variant="destructive"
							onClick={() => {
								if (deleting) run((file) => deleteProfile(file, deleting.id))
								setDeleting(null)
							}}>
							{m.delete()}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</div>
	)
}

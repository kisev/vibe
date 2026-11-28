import { ChevronRight, SlidersHorizontal, AudioLines } from 'lucide-react'
import { DEFAULT_MODEL_OPTIONS } from '~/providers/preference'
import { hidesDecodingOptions, hidesStableTimestamps } from '~/lib/model'
import { m } from '~/paraglide/messages.js'
import { Input } from '~/components/ui/input'
import { Switch } from '~/components/ui/switch'
import { ActionRow, SettingsGroup, SettingsNote, SettingsRow, type SettingsViewModel } from './shared'

/** '' means the engine default; anything finite is clamped into [1, max]. The UI clamps for
 * friendliness while the server stays the source of truth. */
export function parseChunkSeconds(raw: string, max: number): number | null {
	if (raw === '') return null
	const parsed = Number(raw)
	if (!Number.isFinite(parsed)) return null
	return Math.max(1, Math.min(parsed, max))
}

export function TuningSection({ vm, onOpenWhisper, onOpenAudio }: { vm: SettingsViewModel; onOpenWhisper: () => void; onOpenAudio: () => void }) {
	const options = vm.preference.modelOptions
	const hidesStable = hidesStableTimestamps(vm.preference.modelMetadata?.capabilities)
	const hidesDecoding = hidesDecodingOptions(vm.preference.modelMetadata?.capabilities)
	const maxInputSeconds = vm.preference.modelMetadata?.capabilities.max_input_seconds ?? null
	const customized =
		Boolean(options.translate) ||
		(Object.keys(DEFAULT_MODEL_OPTIONS) as (keyof typeof DEFAULT_MODEL_OPTIONS)[])
			.filter((key) => key !== 'lang' && key !== 'verbose')
			.some((key) => (options[key] ?? DEFAULT_MODEL_OPTIONS[key]) !== DEFAULT_MODEL_OPTIONS[key])

	return (
		<div className="space-y-6">
			<SettingsGroup>
				<SettingsRow label={m.enableDiarization()} hint={m.infoDiarization()} description={m.diarizationExplanation()}>
					<Switch checked={vm.preference.diarizeEnabled} onCheckedChange={vm.toggleDiarization} />
				</SettingsRow>
				{vm.preference.diarizeEnabled && <SettingsNote>{m.diarizeMaxSpeakersNote()}</SettingsNote>}
				{!hidesStable && (
					<>
						<SettingsRow label={m.enableStableTimestamps()} hint={m.stableTimestampsInfo()} description={m.stableTimestampsExplanation()}>
							<Switch checked={vm.preference.stableTimestampsEnabled} onCheckedChange={vm.handleStableTimestampsToggle} />
						</SettingsRow>
						{vm.preference.stableTimestampsEnabled && <SettingsNote>{m.stableTimestampsSlowNote()}</SettingsNote>}
					</>
				)}
			</SettingsGroup>
			{maxInputSeconds != null && (
				<SettingsGroup title={m.longRecordings()}>
					<SettingsRow
						label={m.chunkLength()}
						hint={m.chunkLengthInfo({ max: maxInputSeconds })}
						description={m.chunkLengthExplanation({ max: maxInputSeconds })}>
						<Input
							type="number"
							min={1}
							max={maxInputSeconds}
							step={1}
							aria-label={m.chunkLength()}
							className="w-24"
							value={vm.preference.chunkSeconds ?? ''}
							onChange={(event) => vm.preference.setChunkSeconds(parseChunkSeconds(event.target.value, maxInputSeconds))}
						/>
					</SettingsRow>
				</SettingsGroup>
			)}
			<SettingsGroup>
				{hidesDecoding ? (
					// The note explains the Whisper options that this model hides; it belongs here,
					// not beside the speaker toggle where it read as a limit on separation.
					<SettingsNote>{m.whisperOnlyOptionsNote()}</SettingsNote>
				) : (
					<ActionRow
						label={
							<span className="flex items-center gap-2">
								<SlidersHorizontal className="h-4 w-4 text-muted-foreground" />
								{m.whisperOptions()}
								{customized && (
									<span className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{m.tuningCustomized()}</span>
								)}
							</span>
						}
						hint={m.whisperOptionsInfo()}
						description={m.whisperOptionsExplanation()}
						icon={<ChevronRight className="h-4 w-4 rtl:rotate-180" />}
						activateOnClick
						onClick={onOpenWhisper}
					/>
				)}
				<ActionRow
					label={
						<span className="flex items-center gap-2">
							<AudioLines className="h-4 w-4 text-muted-foreground" />
							{m.audioProcessing()}
						</span>
					}
					hint={m.audioProcessingInfo()}
					description={m.audioProcessingExplanation()}
					icon={<ChevronRight className="h-4 w-4 rtl:rotate-180" />}
					activateOnClick
					onClick={onOpenAudio}
				/>
			</SettingsGroup>
		</div>
	)
}

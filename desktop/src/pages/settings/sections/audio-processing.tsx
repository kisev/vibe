import { RotateCcw } from 'lucide-react'
import { m } from '~/paraglide/messages.js'
import { Input } from '~/components/ui/input'
import { Switch } from '~/components/ui/switch'
import { ActionRow, SettingsGroup, SettingsRow, rowControlClass, type SettingsViewModel } from './shared'

export function AudioProcessingSection({ vm }: { vm: SettingsViewModel }) {
	return (
		<div className="space-y-6">
			<SettingsGroup>
				<SettingsRow label={m.normalizeLoudness()} hint={m.infoNormalizeLoudness()} description={m.normalizeLoudnessExplanation()}>
					<Switch
						checked={vm.preference.ffmpegOptions.normalize_loudness}
						onCheckedChange={(checked) => vm.preference.setFfmpegOptions({ ...vm.preference.ffmpegOptions, normalize_loudness: checked })}
					/>
				</SettingsRow>
				<SettingsRow
					label={m.customFfmpegCommand()}
					// The command template is the point of this row; it wraps instead of
					// clamping, so the full text stays readable (the phone rows' pattern).
					hint="ffmpeg -i {input} -ar 16000 -ac 1 -c:a pcm_s16le {custom_command} -hide_banner -y -loglevel error"
					clampHint={false}
					description={m.customFfmpegCommandExplanation()}>
					<Input
						value={vm.preference.ffmpegOptions.custom_command ?? ''}
						onChange={(e) => vm.preference.setFfmpegOptions({ ...vm.preference.ffmpegOptions, custom_command: e.target.value || null })}
						placeholder={vm.preference.ffmpegOptions.normalize_loudness ? '-af loudnorm=I=-16:TP=-1.5:LRA=11' : '-af ...'}
						type="text"
						className={`w-64 ${rowControlClass}`}
					/>
				</SettingsRow>
			</SettingsGroup>
			<SettingsGroup>
				<ActionRow
					label={m.resetAudioProcessing()}
					icon={<RotateCcw className="h-4 w-4" />}
					activateOnClick
					onClick={() => vm.preference.setFfmpegOptions({ normalize_loudness: true, custom_command: null })}
				/>
			</SettingsGroup>
		</div>
	)
}

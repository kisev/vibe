import { openUrl } from '@tauri-apps/plugin-opener'
import { m } from '~/paraglide/messages.js'
import { ReactComponent as LinkIcon } from '~/icons/link.svg'
import * as config from '~/lib/config'
import { Switch } from '~/components/ui/switch'
import { ActionRow, SettingsGroup, SettingsRow, type SettingsViewModel } from './shared'

export function PrivacySection({ vm }: { vm: SettingsViewModel }) {
	return (
		<div className="space-y-6">
			<SettingsGroup>
				<SettingsRow label={m.saveProjects()} hint={m.saveProjectsInfo()} description={m.saveProjectsExplanation()}>
					<Switch checked={vm.preference.saveTranscripts} onCheckedChange={vm.preference.setSaveTranscripts} />
				</SettingsRow>
				<ActionRow label={m.privacyPolicy()} icon={<LinkIcon className="h-4 w-4" />} onClick={() => openUrl(config.privacyPolicyURL)} />
			</SettingsGroup>

			{/* Every AI feature is local-only now, so state that boundary once for all of them. */}
			<SettingsGroup title={m.privacyAi()}>
				<p className="px-4 py-3 text-sm text-muted-foreground">{m.privacyAiBody()}</p>
			</SettingsGroup>

			{/* The live assistant is the one AI path that runs during a meeting, so name its boundary. */}
			<SettingsGroup title={m.privacyAssistant()}>
				<p className="px-4 py-3 text-sm text-muted-foreground">{m.privacyAssistantBody()}</p>
			</SettingsGroup>

			{/* Voice prints are biometric data: say where they live and that nothing is sent. */}
			<SettingsGroup title={m.privacyVoiceProfiles()}>
				<p className="px-4 py-3 text-sm text-muted-foreground">{m.privacyVoiceProfilesBody()}</p>
			</SettingsGroup>
		</div>
	)
}

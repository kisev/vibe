import { app } from '@tauri-apps/api'

/** Just the number, for links that address one release. */
export async function getVersionNumber() {
	return app.getVersion()
}

export async function getPrettyVersion() {
	const appVersion = await app.getVersion()
	const appName = await app.getName()
	return `${appName} ${appVersion}`
}

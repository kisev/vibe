import { useCallback, useEffect, useRef, useState } from 'react'

import { emptyProfiles, loadProfiles, saveProfiles, type SpeakerProfilesFile } from './speaker-profiles'

/**
 * The local voice-profile store as React state. Loaded once per mount from
 * `speaker-profiles.json`; every mutation is written back atomically and
 * applied to the screen immediately, so the settings list and the speaker
 * panel always agree.
 */
export function useSpeakerProfiles() {
	const [file, setFile] = useState<SpeakerProfilesFile>(() => emptyProfiles())
	const [loading, setLoading] = useState(true)
	const fileRef = useRef(file)
	fileRef.current = file

	const reload = useCallback(async () => {
		setLoading(true)
		const loaded = await loadProfiles()
		fileRef.current = loaded
		setFile(loaded)
		setLoading(false)
	}, [])

	useEffect(() => {
		void reload()
	}, [reload])

	/** Apply a pure change to the store and persist it; a failed write keeps the screen state. */
	const mutate = useCallback(async (change: (file: SpeakerProfilesFile) => SpeakerProfilesFile) => {
		const next = change(fileRef.current)
		fileRef.current = next
		setFile(next)
		await saveProfiles(next)
	}, [])

	return { file, profiles: file.profiles, loading, reload, mutate }
}

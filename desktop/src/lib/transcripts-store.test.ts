// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from 'vitest'

const disk = vi.hoisted(() => ({
	files: new Map<string, string | Uint8Array>(),
	directories: new Set<string>(),
	failCopies: false,
	failWrites: 0,
}))

vi.mock('@tauri-apps/api/path', async () => {
	const path = await import('node:path')
	return {
		documentDir: async () => '/documents',
		join: async (...parts: string[]) => path.posix.join(...parts),
		dirname: async (value: string) => path.posix.dirname(value),
		basename: async (value: string) => path.posix.basename(value),
	}
})

vi.mock('@tauri-apps/plugin-fs', () => ({
	exists: async (path: string) => disk.files.has(path) || disk.directories.has(path),
	mkdir: async (path: string, options?: { recursive?: boolean }) => {
		if (disk.directories.has(path) && !options?.recursive) throw new Error(`exists: ${path}`)
		disk.directories.add(path)
	},
	writeTextFile: async (path: string, value: string) => {
		if (disk.failWrites > 0) {
			disk.failWrites -= 1
			throw new Error('disk full')
		}
		disk.files.set(path, value)
	},
	readTextFile: async (path: string) => {
		const value = disk.files.get(path)
		if (typeof value !== 'string') throw new Error(`not text: ${path}`)
		return value
	},
	copyFile: async (source: string, target: string) => {
		if (disk.failCopies) throw new Error('copy failed')
		const value = disk.files.get(source)
		if (value === undefined) throw new Error(`missing: ${source}`)
		disk.files.set(target, value)
	},
	rename: async (source: string, target: string) => {
		if (disk.directories.has(source)) {
			if (disk.directories.has(target)) throw new Error(`exists: ${target}`)
			disk.directories.delete(source)
			disk.directories.add(target)
			for (const directory of [...disk.directories]) {
				if (!directory.startsWith(`${source}/`)) continue
				disk.directories.delete(directory)
				disk.directories.add(`${target}${directory.slice(source.length)}`)
			}
			for (const [path, value] of [...disk.files]) {
				if (!path.startsWith(`${source}/`)) continue
				disk.files.delete(path)
				disk.files.set(`${target}${path.slice(source.length)}`, value)
			}
			return
		}
		const value = disk.files.get(source)
		if (value === undefined) throw new Error(`missing: ${source}`)
		disk.files.set(target, value)
		disk.files.delete(source)
	},
	remove: async (path: string, options?: { recursive?: boolean }) => {
		disk.files.delete(path)
		if (options?.recursive) {
			for (const file of [...disk.files.keys()]) if (file.startsWith(`${path}/`)) disk.files.delete(file)
			for (const directory of [...disk.directories]) if (directory === path || directory.startsWith(`${path}/`)) disk.directories.delete(directory)
		}
	},
	readDir: async () => [],
}))

import { renameMeeting, variantRecordPath } from './meeting-store'
import type { SpeakerMemory } from './speaker-memory'
import {
	deleteWithPlaybackHoldsReleased,
	isSaveTranscriptFailure,
	PLAYBACK_RELEASE_EVENT,
	PLAYBACK_RELEASE_SETTLE_MS,
	readTranscript,
	resolveProjectAudio,
	saveTranscript,
	type SaveTranscriptResult,
} from './transcripts-store'

const createdAt = new Date(2026, 7, 26, 10, 20, 30)
const segments = [{ start: 0, stop: 100, text: 'Hello' }]
const diarizedSegments = [{ start: 0, stop: 100, text: 'Hello', speaker: 1 }]
const speakerMemory: SpeakerMemory = { 1: { confidence: 90, band: 75, state: 'auto', profileId: 'a', profileName: 'Анна' } }

/** Narrow a save's answer to its result; the refusal and the silent failure are assertion failures. */
function expectSaved(outcome: Awaited<ReturnType<typeof saveTranscript>>): SaveTranscriptResult {
	expect(outcome).not.toBeNull()
	expect(isSaveTranscriptFailure(outcome)).toBe(false)
	return outcome as SaveTranscriptResult
}

beforeEach(() => {
	disk.files.clear()
	disk.directories.clear()
	disk.failCopies = false
	disk.failWrites = 0
})

describe('project media ownership', () => {
	it('persists an untranscribed recording as a playable empty project', async () => {
		disk.files.set('/temp/meeting.wav', new Uint8Array([1, 2, 3]))

		const saved = expectSaved(
			await saveTranscript({
				name: 'Record-meeting',
				sourcePath: '/temp/meeting.wav',
				projectsPath: '/media/projects',
				moveSourceMedia: true,
				createdAt,
				segments: [],
			}),
		)

		const record = await readTranscript(saved.recordPath)
		expect(record?.segments).toEqual([])
		expect(record?.sourcePath).toBe(saved.mediaPath)
		expect(disk.files.has(saved.mediaPath)).toBe(true)
		expect(disk.files.has('/temp/meeting.wav')).toBe(false)
	})

	it('moves Vibe-created media into the selected projects folder', async () => {
		disk.files.set('/temp/capture.wav', new Uint8Array([1, 2, 3]))

		const saved = expectSaved(
			await saveTranscript({
				name: 'Record-capture',
				sourcePath: '/temp/capture.wav',
				projectsPath: '/media/projects',
				moveSourceMedia: true,
				createdAt,
				segments,
			}),
		)

		expect(saved.recordPath).toMatch(/^\/media\/projects\/Record-capture-20260826-102030\/transcripts\/.+\.vibe\.json$/)
		expect(saved.mediaPath).toBe('/media/projects/Record-capture-20260826-102030/audio.wav')
		expect(disk.files.has('/temp/capture.wav')).toBe(false)
		const record = await readTranscript(saved.recordPath)
		const audioPath = record && (await resolveProjectAudio(saved.recordPath, record))
		expect(audioPath).toBe('/media/projects/Record-capture-20260826-102030/audio.wav')
		expect(record?.sourcePath).toBe(audioPath)
	})

	it('copies imported media and leaves the user-owned source untouched', async () => {
		disk.files.set('/user/interview.m4a', new Uint8Array([4, 5, 6]))

		const saved = expectSaved(
			await saveTranscript({
				name: 'File-interview',
				sourcePath: '/user/interview.m4a',
				projectsPath: '/media/projects',
				createdAt,
				segments,
			}),
		)

		expect(disk.files.has('/user/interview.m4a')).toBe(true)
		const record = await readTranscript(saved.recordPath)
		expect(record?.sourcePath).toBe('/user/interview.m4a')
		expect(await resolveProjectAudio(saved.recordPath, record!)).toBe('/media/projects/File-interview-20260826-102030/audio.m4a')
	})

	it('keeps staged media and removes the incomplete project when its copy fails', async () => {
		disk.files.set('/temp/capture.wav', new Uint8Array([1]))
		disk.failCopies = true

		const saved = await saveTranscript({
			name: 'Record-capture',
			sourcePath: '/temp/capture.wav',
			projectsPath: '/media/projects',
			moveSourceMedia: true,
			createdAt,
			segments,
		})

		expect(saved).toBeNull()
		expect(disk.files.has('/temp/capture.wav')).toBe(true)
		expect(disk.directories.has('/media/projects/Record-capture-20260826-102030')).toBe(false)
	})

	it('keeps staged media when final metadata cannot be written', async () => {
		disk.files.set('/temp/capture.wav', new Uint8Array([1]))
		disk.failWrites = 1

		const saved = await saveTranscript({
			name: 'Record-capture',
			sourcePath: '/temp/capture.wav',
			projectsPath: '/media/projects',
			moveSourceMedia: true,
			createdAt,
			segments,
		})

		expect(saved).toBeNull()
		expect(disk.files.has('/temp/capture.wav')).toBe(true)
	})

	it('saves imported metadata against the external source when copying fails', async () => {
		disk.files.set('/user/interview.m4a', new Uint8Array([1]))
		disk.failCopies = true

		const saved = expectSaved(
			await saveTranscript({
				name: 'File-interview',
				sourcePath: '/user/interview.m4a',
				projectsPath: '/media/projects',
				createdAt,
				segments,
			}),
		)

		expect(saved.mediaPath).toBe('/user/interview.m4a')
		expect((await readTranscript(saved.recordPath))?.sourcePath).toBe('/user/interview.m4a')
	})

	it('atomically reserves distinct folders for concurrent same-second saves', async () => {
		disk.files.set('/user/one.wav', new Uint8Array([1]))
		disk.files.set('/user/two.wav', new Uint8Array([2]))
		const input = { name: 'Meeting', projectsPath: '/media/projects', createdAt, segments }

		const [first, second] = await Promise.all([
			saveTranscript({ ...input, sourcePath: '/user/one.wav' }),
			saveTranscript({ ...input, sourcePath: '/user/two.wav' }),
		]).then((outcomes) => outcomes.map(expectSaved))

		expect(first.recordPath).not.toBe(second.recordPath)
		const folders = [first, second].map((saved) => saved?.recordPath.replace(/\/transcripts\/.+$/, ''))
		expect(new Set(folders)).toEqual(new Set(['/media/projects/Meeting-20260826-102030', '/media/projects/Meeting-2-20260826-102030']))
	})

	it('renames project media paths and avoids an occupied target', async () => {
		disk.files.set('/temp/capture.wav', new Uint8Array([1]))
		await saveTranscript({
			name: 'Original',
			sourcePath: '/temp/capture.wav',
			projectsPath: '/media/projects',
			moveSourceMedia: true,
			createdAt,
			segments,
		})
		disk.directories.add('/media/projects/Renamed-20260826-102030')

		const renamed = await renameMeeting('/media/projects/Original-20260826-102030', 'Renamed')
		const variant = renamed!.variants[0]!
		const record = await readTranscript(await variantRecordPath(renamed!.folder, variant))

		expect(renamed?.folder).toBe('/media/projects/Renamed-2-20260826-102030')
		expect(record?.sourcePath).toBe('/media/projects/Renamed-2-20260826-102030/audio.wav')
		expect(record?.name).toBe('Renamed')
	})

	it('rolls the project folder back when renamed metadata cannot be written', async () => {
		disk.files.set('/temp/capture.wav', new Uint8Array([1]))
		const saved = expectSaved(
			await saveTranscript({
				name: 'Original',
				sourcePath: '/temp/capture.wav',
				projectsPath: '/media/projects',
				moveSourceMedia: true,
				createdAt,
				segments,
			}),
		)
		disk.failWrites = 1

		expect(await renameMeeting('/media/projects/Original-20260826-102030', 'Broken')).toBeNull()
		expect(await readTranscript(saved.recordPath)).not.toBeNull()
		expect(disk.directories.has('/media/projects/Broken-20260826-102030')).toBe(false)
	})

	it('keeps one track per device under tracks/ and moves the staged files', async () => {
		disk.files.set('/temp/mix.wav', new Uint8Array([1]))
		disk.files.set('/temp/track-a.wav', new Uint8Array([2]))
		disk.files.set('/temp/track-b.wav', new Uint8Array([3]))

		const saved = expectSaved(
			await saveTranscript({
				name: 'Record-meeting',
				sourcePath: '/temp/mix.wav',
				projectsPath: '/media/projects',
				moveSourceMedia: true,
				createdAt,
				segments: [],
				tracks: [
					{ path: '/temp/track-a.wav', name: 'USB Mic' },
					{ path: '/temp/track-b.wav', name: 'Line Out', truncated: true },
				],
			}),
		)

		const record = await readTranscript(saved.recordPath)
		expect(record?.tracks?.map((track) => track.name)).toEqual(['USB Mic', 'Line Out'])
		expect(record?.tracks?.[0]?.file).toMatch(/^tracks\/01-USB Mic\.wav$/)
		expect(record?.tracks?.[1]).toMatchObject({ truncated: true })
		for (const track of record?.tracks ?? []) {
			expect(disk.files.has(`/media/projects/Record-meeting-20260826-102030/${track.file}`)).toBe(true)
		}
		// The project holds its own copies; the staged temp tracks are gone.
		expect(disk.files.has('/temp/track-a.wav')).toBe(false)
		expect(disk.files.has('/temp/track-b.wav')).toBe(false)
	})
})

describe('the media copy is mandatory when speakers ran', () => {
	it('refuses a diarized save whose copy fails, with a named error', async () => {
		disk.files.set('/user/interview.m4a', new Uint8Array([1]))
		disk.failCopies = true

		const outcome = await saveTranscript({
			name: 'File-interview',
			sourcePath: '/user/interview.m4a',
			projectsPath: '/media/projects',
			createdAt,
			segments: diarizedSegments,
			speakerMemory,
		})

		expect(isSaveTranscriptFailure(outcome)).toBe(true)
		expect(outcome).toMatchObject({ reason: 'media-copy' })
		// Nothing was persisted: no record, no media, no leftover project folder.
		expect([...disk.files.keys()].filter((path) => path.includes('File-interview'))).toEqual([])
		expect(disk.directories.has('/media/projects/File-interview-20260826-102030')).toBe(false)
	})

	it('refuses a diarized save whose source has no usable extension, with a named error', async () => {
		const outcome = await saveTranscript({
			name: 'File-interview',
			sourcePath: '/user/no-extension',
			projectsPath: '/media/projects',
			createdAt,
			segments: diarizedSegments,
		})

		expect(outcome).toMatchObject({ reason: 'media-copy' })
		expect(disk.directories.has('/media/projects/File-interview-20260826-102030')).toBe(false)
	})

	it('requires the copy for a record that carries speaker memory alone', async () => {
		disk.files.set('/user/interview.m4a', new Uint8Array([1]))
		disk.failCopies = true

		const outcome = await saveTranscript({
			name: 'File-interview',
			sourcePath: '/user/interview.m4a',
			projectsPath: '/media/projects',
			createdAt,
			segments,
			speakerMemory,
		})

		expect(isSaveTranscriptFailure(outcome)).toBe(true)
	})

	it('keeps the best-effort external source for a non-diarized save whose copy fails', async () => {
		disk.files.set('/user/interview.m4a', new Uint8Array([1]))
		disk.failCopies = true

		const saved = expectSaved(
			await saveTranscript({
				name: 'File-interview',
				sourcePath: '/user/interview.m4a',
				projectsPath: '/media/projects',
				createdAt,
				segments,
			}),
		)

		expect(saved.mediaPath).toBe('/user/interview.m4a')
		expect((await readTranscript(saved.recordPath))?.sourcePath).toBe('/user/interview.m4a')
	})

	it('saves a diarized transcript whose copy succeeds, with its playable media beside it', async () => {
		disk.files.set('/user/interview.m4a', new Uint8Array([1]))

		const saved = expectSaved(
			await saveTranscript({
				name: 'File-interview',
				sourcePath: '/user/interview.m4a',
				projectsPath: '/media/projects',
				createdAt,
				segments: diarizedSegments,
				speakerMemory,
			}),
		)

		const record = await readTranscript(saved.recordPath)
		expect(record?.speakerMemory).toEqual(speakerMemory)
		expect(await resolveProjectAudio(saved.recordPath, record!)).toBe('/media/projects/File-interview-20260826-102030/audio.m4a')
	})
})

describe('deleting with the playback holds released', () => {
	it('asks for the holds before every removal attempt and retries once when the file is locked', async () => {
		vi.useFakeTimers()
		try {
			const events: string[] = []
			const onRelease = (event: Event) => events.push((event as CustomEvent<{ folder?: string }>).detail?.folder ?? '')
			window.addEventListener(PLAYBACK_RELEASE_EVENT, onRelease)
			const seenBeforeAttempt: number[] = []
			let attempts = 0
			const remove = vi.fn(async () => {
				seenBeforeAttempt.push(events.length)
				attempts += 1
				// The first removal hits the still-open handle; the second runs after the release landed.
				return attempts > 1
			})
			const removed = deleteWithPlaybackHoldsReleased('/projects/standup', remove)
			await vi.advanceTimersByTimeAsync(PLAYBACK_RELEASE_SETTLE_MS)
			expect(await removed).toBe(true)

			// Both removal attempts ran after a release ask for exactly this meeting.
			expect(events).toEqual(['/projects/standup', '/projects/standup'])
			expect(seenBeforeAttempt).toEqual([1, 2])
			expect(remove).toHaveBeenCalledTimes(2)
			window.removeEventListener(PLAYBACK_RELEASE_EVENT, onRelease)
		} finally {
			vi.useRealTimers()
		}
	})

	it('reports the failure after the one retry when the file stays locked', async () => {
		vi.useFakeTimers()
		try {
			const remove = vi.fn(async () => false)
			const removed = deleteWithPlaybackHoldsReleased('/projects/standup', remove)
			await vi.advanceTimersByTimeAsync(PLAYBACK_RELEASE_SETTLE_MS)

			expect(await removed).toBe(false)
			expect(remove).toHaveBeenCalledTimes(2)
		} finally {
			vi.useRealTimers()
		}
	})

	it('treats a rejection as a failed attempt and still reports false after the retry', async () => {
		vi.useFakeTimers()
		try {
			const remove = vi.fn(async () => {
				throw new Error('locked')
			})
			const removed = deleteWithPlaybackHoldsReleased('/projects/standup', remove)
			await vi.advanceTimersByTimeAsync(PLAYBACK_RELEASE_SETTLE_MS)

			expect(await removed).toBe(false)
			expect(remove).toHaveBeenCalledTimes(2)
		} finally {
			vi.useRealTimers()
		}
	})

	it('recovers when the first attempt rejects and the retry succeeds', async () => {
		vi.useFakeTimers()
		try {
			const remove = vi.fn(async () => {
				if (remove.mock.calls.length === 1) throw new Error('transient')
				return true
			})
			const removed = deleteWithPlaybackHoldsReleased('/projects/standup', remove)
			await vi.advanceTimersByTimeAsync(PLAYBACK_RELEASE_SETTLE_MS)

			expect(await removed).toBe(true)
			expect(remove).toHaveBeenCalledTimes(2)
		} finally {
			vi.useRealTimers()
		}
	})

	it('never retries a removal that succeeds the first time', async () => {
		const remove = vi.fn(async () => true)
		expect(await deleteWithPlaybackHoldsReleased('/projects/standup', remove)).toBe(true)
		expect(remove).toHaveBeenCalledTimes(1)
	})
})

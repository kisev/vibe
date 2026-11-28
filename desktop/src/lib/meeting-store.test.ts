import { beforeEach, describe, expect, it, vi } from 'vitest'

const disk = vi.hoisted(() => ({
	files: new Map<string, string | Uint8Array>(),
	directories: new Set<string>(),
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

function addDirectory(path: string) {
	const parts = path.split('/').filter(Boolean)
	for (let index = 1; index <= parts.length; index += 1) disk.directories.add(`/${parts.slice(0, index).join('/')}`)
}

vi.mock('@tauri-apps/plugin-fs', () => ({
	exists: async (path: string) => disk.files.has(path) || disk.directories.has(path),
	mkdir: async (path: string, options?: { recursive?: boolean }) => {
		if (disk.directories.has(path) && !options?.recursive) throw new Error(`exists: ${path}`)
		if (options?.recursive) addDirectory(path)
		else {
			const parent = path.slice(0, path.lastIndexOf('/'))
			if (parent) addDirectory(parent)
			disk.directories.add(path)
		}
	},
	writeTextFile: async (path: string, value: string) => {
		disk.files.set(path, value)
	},
	readTextFile: async (path: string) => {
		const value = disk.files.get(path)
		if (typeof value !== 'string') throw new Error(`not text: ${path}`)
		return value
	},
	copyFile: async (source: string, target: string) => {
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
		disk.directories.delete(path)
		if (options?.recursive) {
			for (const file of [...disk.files.keys()]) if (file.startsWith(`${path}/`)) disk.files.delete(file)
			for (const directory of [...disk.directories]) if (directory.startsWith(`${path}/`)) disk.directories.delete(directory)
		}
	},
	readDir: async (path: string) => {
		const prefix = `${path.replace(/\/$/, '')}/`
		const names = new Map<string, boolean>()
		for (const directory of disk.directories) {
			if (!directory.startsWith(prefix)) continue
			const rest = directory.slice(prefix.length)
			if (rest && !rest.includes('/')) names.set(rest, true)
		}
		for (const file of disk.files.keys()) {
			if (!file.startsWith(prefix)) continue
			const rest = file.slice(prefix.length)
			if (rest && !rest.includes('/')) names.set(rest, false)
		}
		return [...names].map(([name, isDirectory]) => ({ name, isDirectory, isFile: !isDirectory, isSymlink: false }))
	},
}))

import {
	appendTranscriptVariant,
	attachMeetingVideo,
	deleteMeetingVariant,
	ensureMeeting,
	listMeetings,
	readMeetingIndex,
	readMeetingVariant,
	renameMeeting,
	variantsWithAvailability,
	variantRecordPath,
} from './meeting-store'
import { isSaveTranscriptFailure, saveTranscript, type SaveTranscriptResult } from './transcripts-store'
import { alignVariants } from './variant-comparison'

const created = new Date(2026, 7, 26, 10, 20, 30)

/** The save result, with a refusal narrowed away: these meetings carry no speaker state. */
function expectSaved(outcome: Awaited<ReturnType<typeof saveTranscript>>): SaveTranscriptResult {
	expect(outcome).not.toBeNull()
	expect(isSaveTranscriptFailure(outcome)).toBe(false)
	return outcome as SaveTranscriptResult
}

function record(overrides: Record<string, unknown> = {}) {
	return JSON.stringify({
		version: 1,
		name: 'standup',
		sourcePath: '/user/standup.mp3',
		createdAt: created.toISOString(),
		language: 'en',
		modelPath: '/models/medium.bin',
		segments: [{ start: 0, stop: 100, text: 'Hello' }],
		...overrides,
	})
}

function seedProject(folder: string, contents: string, audio = true) {
	addDirectory(folder)
	disk.files.set(`${folder}/transcript.vibe.json`, contents)
	if (audio) disk.files.set(`${folder}/audio.mp3`, new Uint8Array([1, 2, 3]))
}

beforeEach(() => {
	disk.files.clear()
	disk.directories.clear()
	addDirectory('/projects')
})

describe('meeting migration', () => {
	it('turns a single-transcript project folder into a one-variant meeting', async () => {
		seedProject('/projects/standup-20260826-102030', record())

		const meetings = await listMeetings('/projects')

		expect(meetings).toHaveLength(1)
		const meeting = meetings[0]!
		expect(meeting.name).toBe('standup')
		expect(meeting.variants).toHaveLength(1)
		expect(meeting.activeVariantId).toBe(meeting.variants[0]!.id)
		// Nothing was deleted before the replacement was durable.
		expect(disk.files.has(`/projects/standup-20260826-102030/transcript.vibe.json`)).toBe(false)
		expect(disk.files.has(`/projects/standup-20260826-102030/meeting.json`)).toBe(true)
		const variantPath = await variantRecordPath(meeting.folder, meeting.variants[0]!)
		expect(disk.files.has(variantPath)).toBe(true)
		expect((await readMeetingVariant(meeting.folder, meeting.variants[0]!))?.segments).toHaveLength(1)

		// A second listing reads the index instead of migrating again.
		const again = await listMeetings('/projects')
		expect(again[0]?.id).toBe(meeting.id)
		expect(again[0]?.variants).toHaveLength(1)
	})

	it('migrates a flat legacy save into a meeting folder', async () => {
		disk.files.set('/projects/legacy-interview-20260810-101500.vibe.json', record({ name: 'legacy-interview' }))

		const meetings = await listMeetings('/projects')

		expect(meetings).toHaveLength(1)
		expect(meetings[0]?.name).toBe('legacy-interview')
		expect(disk.files.has('/projects/legacy-interview-20260810-101500.vibe.json')).toBe(false)
		expect(meetings[0]?.variants).toHaveLength(1)
	})

	it('groups duplicate transcripts of the same source and capture date, newest active', async () => {
		seedProject('/projects/standup-20260826-102030', record({ createdAt: new Date(2026, 7, 26, 9, 0, 0).toISOString(), modelPath: '/models/small.bin' }))
		seedProject(
			'/projects/standup-2-20260826-113000',
			record({ createdAt: new Date(2026, 7, 26, 11, 30, 0).toISOString(), modelPath: '/models/medium.bin' }),
		)

		const meetings = await listMeetings('/projects')

		expect(meetings).toHaveLength(1)
		const meeting = meetings[0]!
		expect(meeting.variants).toHaveLength(2)
		expect(meeting.variants.map((variant) => variant.modelPath).sort()).toEqual(['/models/medium.bin', '/models/small.bin'])
		const active = meeting.variants.find((variant) => variant.id === meeting.activeVariantId)
		expect(active?.modelPath).toBe('/models/medium.bin')
		// Every variant record is readable and the donor index points at the canonical meeting.
		for (const variant of meeting.variants) expect(await readMeetingVariant(meeting.folder, variant)).not.toBeNull()
		const donor = await readMeetingIndex('/projects/standup-20260826-102030')
		expect(donor?.mergedInto).toBe(meeting.id)

		// Idempotent: a later listing still shows one meeting with both variants.
		const again = await listMeetings('/projects')
		expect(again).toHaveLength(1)
		expect(again[0]?.variants).toHaveLength(2)
	})

	it('keeps same-source transcripts from different days apart', async () => {
		seedProject('/projects/standup-20260826-102030', record())
		seedProject('/projects/standup-2-20260827-102030', record({ createdAt: new Date(2026, 7, 27, 10, 20, 30).toISOString() }))

		const meetings = await listMeetings('/projects')

		expect(meetings).toHaveLength(2)
	})
})

describe('variants', () => {
	it('appends a re-run to the same meeting and keeps the row count at one', async () => {
		disk.files.set('/user/standup.mp3', new Uint8Array([1, 2, 3]))
		const saved = expectSaved(
			await saveTranscript({
				name: 'standup',
				sourcePath: '/user/standup.mp3',
				projectsPath: '/projects',
				createdAt: created,
				segments: [{ start: 0, stop: 100, text: 'Hello' }],
				modelPath: '/models/small.bin',
				language: 'en',
			}),
		)
		expect(saved).not.toBeNull()

		const appended = await appendTranscriptVariant({
			folder: saved!.meetingFolder,
			name: 'standup',
			sourcePath: saved!.mediaPath,
			createdAt: new Date(2026, 7, 26, 11, 0, 0),
			segments: [{ start: 0, stop: 100, text: 'Hi' }],
			modelPath: '/models/medium.bin',
			language: 'de',
			options: { translate: true },
			speakerNames: { 1: 'Alice' },
		})
		expect(appended).not.toBeNull()

		const meetings = await listMeetings('/projects')
		expect(meetings).toHaveLength(1)
		expect(meetings[0]?.variants).toHaveLength(2)
		expect(meetings[0]?.activeVariantId).toBe(appended!.variant.id)
		expect(appended!.index.variants[1]).toMatchObject({ modelPath: '/models/medium.bin', language: 'de', options: { translate: true } })
		// The media was copied once and the second variant reuses it.
		expect(disk.files.has(`${saved!.meetingFolder}/audio.mp3`)).toBe(true)
		expect(appended!.mediaPath).toBe(`${saved!.meetingFolder}/audio.mp3`)
	})

	it('keeps speaker names and memory per variant', async () => {
		disk.files.set('/user/standup.mp3', new Uint8Array([1, 2, 3]))
		const saved = expectSaved(
			await saveTranscript({
				name: 'standup',
				sourcePath: '/user/standup.mp3',
				projectsPath: '/projects',
				createdAt: created,
				segments: [{ start: 0, stop: 100, text: 'Hello' }],
			}),
		)

		const first = await appendTranscriptVariant({
			folder: saved!.meetingFolder,
			name: 'standup',
			sourcePath: saved!.mediaPath,
			segments: [{ start: 0, stop: 100, text: 'Hello' }],
			speakerNames: { 1: 'Alice' },
			speakerMemory: { 1: { confidence: 90, band: 75, state: 'accepted' } },
		})
		const second = await appendTranscriptVariant({
			folder: saved!.meetingFolder,
			name: 'standup',
			sourcePath: saved!.mediaPath,
			segments: [{ start: 0, stop: 100, text: 'Hello' }],
			speakerNames: { 1: 'Bob' },
		})

		expect((await readMeetingVariant(saved!.meetingFolder, first!.variant))?.speakerNames).toEqual({ 1: 'Alice' })
		expect((await readMeetingVariant(saved!.meetingFolder, first!.variant))?.speakerMemory?.[1]?.state).toBe('accepted')
		expect((await readMeetingVariant(saved!.meetingFolder, second!.variant))?.speakerNames).toEqual({ 1: 'Bob' })
		expect((await readMeetingVariant(saved!.meetingFolder, second!.variant))?.speakerMemory).toBeUndefined()
	})

	it('marks a variant whose record is missing instead of hiding it', async () => {
		disk.files.set('/user/standup.mp3', new Uint8Array([1, 2, 3]))
		const saved = expectSaved(
			await saveTranscript({
				name: 'standup',
				sourcePath: '/user/standup.mp3',
				projectsPath: '/projects',
				createdAt: created,
				segments: [{ start: 0, stop: 100, text: 'Hello' }],
			}),
		)
		const appended = await appendTranscriptVariant({
			folder: saved!.meetingFolder,
			name: 'standup',
			sourcePath: saved!.mediaPath,
			segments: [{ start: 0, stop: 100, text: 'Hi' }],
		})

		disk.files.delete(await variantRecordPath(saved!.meetingFolder, appended!.variant))
		const checked = await variantsWithAvailability(saved!.meetingFolder, appended!.index.variants)

		expect(checked).toHaveLength(2)
		expect(checked.find((variant) => variant.id === appended!.variant.id)?.available).toBe(false)
		expect(checked.find((variant) => variant.id === saved!.variantId)?.available).toBe(true)
	})

	it('compares two variants transcribed with different models by time', async () => {
		disk.files.set('/user/standup.mp3', new Uint8Array([1, 2, 3]))
		const saved = expectSaved(
			await saveTranscript({
				name: 'standup',
				sourcePath: '/user/standup.mp3',
				projectsPath: '/projects',
				createdAt: created,
				segments: [
					{ start: 0, stop: 100, text: 'Hello there' },
					{ start: 100, stop: 200, text: 'Second line' },
				],
				modelPath: '/models/small.bin',
			}),
		)
		const rerun = await appendTranscriptVariant({
			folder: saved!.meetingFolder,
			name: 'standup',
			sourcePath: saved!.mediaPath,
			segments: [
				{ start: 0, stop: 100, text: 'Hello world' },
				{ start: 100, stop: 200, text: 'Second line' },
			],
			modelPath: '/models/medium.bin',
		})

		const meeting = (await listMeetings('/projects'))[0]!
		const original = meeting.variants.find((variant) => variant.id === saved!.variantId)!
		const left = await readMeetingVariant(saved!.meetingFolder, original)
		const right = await readMeetingVariant(saved!.meetingFolder, rerun!.variant)
		const rows = alignVariants(left!.segments, right!.segments)

		expect(rows).toHaveLength(2)
		expect(rows.map((row) => row.differs)).toEqual([true, false])
		expect(rows[0]?.left?.text).toBe('Hello there')
		expect(rows[0]?.right?.text).toBe('Hello world')
	})

	it('acceptance: one meeting row, a re-run variant, a comparison, and names per variant', async () => {
		disk.files.set('/user/standup.mp3', new Uint8Array([1, 2, 3]))
		const saved = expectSaved(
			await saveTranscript({
				name: 'standup',
				sourcePath: '/user/standup.mp3',
				projectsPath: '/projects',
				createdAt: created,
				segments: [{ start: 0, stop: 100, text: 'Hello' }],
			}),
		)
		const rerun = await appendTranscriptVariant({
			folder: saved!.meetingFolder,
			name: 'standup',
			sourcePath: saved!.mediaPath,
			segments: [{ start: 0, stop: 100, text: 'Hello!' }],
			speakerNames: { 1: 'Alice' },
		})

		// One row for the meeting, with the re-run inside it.
		const meetings = await listMeetings('/projects')
		expect(meetings).toHaveLength(1)
		expect(meetings[0]?.variants).toHaveLength(2)

		// The comparison marks the changed text.
		const first = await readMeetingVariant(
			meetings[0]!.folder,
			meetings[0]!.variants.find((variant) => variant.id === saved!.variantId)!,
		)
		const second = await readMeetingVariant(meetings[0]!.folder, rerun!.variant)
		expect(alignVariants(first!.segments, second!.segments)[0]?.differs).toBe(true)

		// Naming in the re-run does not rename the meeting's other variant.
		expect(second!.speakerNames).toEqual({ 1: 'Alice' })
		expect(first!.speakerNames).toBeUndefined()
	})

	it('deletes one variant without removing the meeting, and the last one keeps the recording', async () => {
		disk.files.set('/user/standup.mp3', new Uint8Array([1, 2, 3]))
		const saved = expectSaved(
			await saveTranscript({
				name: 'standup',
				sourcePath: '/user/standup.mp3',
				projectsPath: '/projects',
				createdAt: created,
				segments: [{ start: 0, stop: 100, text: 'Hello' }],
			}),
		)
		const appended = await appendTranscriptVariant({
			folder: saved!.meetingFolder,
			name: 'standup',
			sourcePath: saved!.mediaPath,
			segments: [{ start: 0, stop: 100, text: 'Hi' }],
		})

		expect(await deleteMeetingVariant(saved!.meetingFolder, appended!.variant.id)).toBe(true)
		expect((await listMeetings('/projects'))[0]?.variants).toHaveLength(1)

		// Deleting the last transcription is a transcript delete, not a recording delete: the
		// meeting stays listed, its folder survives and the audio copy is still there to re-run.
		expect(await deleteMeetingVariant(saved!.meetingFolder, saved!.variantId)).toBe(true)
		const meetings = await listMeetings('/projects')
		expect(meetings).toHaveLength(1)
		expect(meetings[0]?.variants).toHaveLength(0)
		expect(meetings[0]?.activeVariantId).toBe('')
		expect(disk.directories.has(saved!.meetingFolder)).toBe(true)
		expect(disk.files.has(`${saved!.meetingFolder}/audio.mp3`)).toBe(true)

		// The store still opens it, and a new run appends a fresh variant to the same folder.
		expect((await ensureMeeting(saved!.meetingFolder))?.variants).toHaveLength(0)
		const rerun = await appendTranscriptVariant({
			folder: saved!.meetingFolder,
			name: 'standup',
			sourcePath: `${saved!.meetingFolder}/audio.mp3`,
			segments: [{ start: 0, stop: 100, text: 'Hello again' }],
		})
		expect(rerun).not.toBeNull()
		expect((await readMeetingIndex(saved!.meetingFolder))?.variants).toHaveLength(1)
	})

	it('a meeting keeps its video when the only transcription is deleted', async () => {
		disk.files.set('/user/standup.mp3', new Uint8Array([1, 2, 3]))
		const saved = expectSaved(
			await saveTranscript({
				name: 'standup',
				sourcePath: '/user/standup.mp3',
				projectsPath: '/projects',
				createdAt: created,
				segments: [{ start: 0, stop: 100, text: 'Hello' }],
			}),
		)
		disk.files.set('/projects/Video 1.mp4', new Uint8Array([9, 9]))
		const video = await attachMeetingVideo(saved!.meetingFolder, '/projects/Video 1.mp4')

		expect(await deleteMeetingVariant(saved!.meetingFolder, saved!.variantId)).toBe(true)

		expect(disk.files.has(video!)).toBe(true)
		expect((await readMeetingIndex(saved!.meetingFolder))?.videoPath).toBe(video)
	})
})

describe('meeting order', () => {
	function segment(text: string) {
		return [{ start: 0, stop: 100, text }]
	}

	async function saveMeeting(name: string, when: Date) {
		const sourcePath = `/user/${name}.mp3`
		disk.files.set(sourcePath, new Uint8Array([1, 2, 3]))
		return expectSaved(
			await saveTranscript({
				name,
				sourcePath,
				projectsPath: '/projects',
				createdAt: when,
				segments: segment('Hello'),
			}),
		)
	}

	it('keeps the creation time and position when a re-run is appended', async () => {
		const morning = await saveMeeting('morning', new Date(2026, 7, 26, 9, 0, 0))
		await saveMeeting('noon', new Date(2026, 7, 26, 12, 0, 0))
		const before = await listMeetings('/projects')
		expect(before.map((meeting) => meeting.name)).toEqual(['noon', 'morning'])
		const createdAt = before.find((meeting) => meeting.name === 'morning')!.createdAt.toISOString()

		const appended = await appendTranscriptVariant({
			folder: morning.meetingFolder,
			name: 'morning',
			sourcePath: morning.mediaPath,
			createdAt: new Date(2026, 7, 26, 18, 0, 0),
			segments: segment('Hi'),
			modelPath: '/models/medium.bin',
		})
		expect(appended).not.toBeNull()

		const after = await listMeetings('/projects')
		expect(after.map((meeting) => meeting.name)).toEqual(['noon', 'morning'])
		expect(after.find((meeting) => meeting.name === 'morning')!.createdAt.toISOString()).toBe(createdAt)
		expect(after.find((meeting) => meeting.name === 'morning')!.variants).toHaveLength(2)
	})

	it('keeps the creation time and position when variants are deleted, including the last one', async () => {
		const morning = await saveMeeting('morning', new Date(2026, 7, 26, 9, 0, 0))
		await saveMeeting('noon', new Date(2026, 7, 26, 12, 0, 0))
		const first = (await listMeetings('/projects')).find((meeting) => meeting.name === 'morning')!
		const appended = await appendTranscriptVariant({
			folder: morning.meetingFolder,
			name: 'morning',
			sourcePath: morning.mediaPath,
			createdAt: new Date(2026, 7, 26, 18, 0, 0),
			segments: segment('Hi'),
		})

		expect(await deleteMeetingVariant(morning.meetingFolder, appended!.variant.id)).toBe(true)
		const afterOne = await listMeetings('/projects')
		expect(afterOne.map((meeting) => meeting.name)).toEqual(['noon', 'morning'])
		expect(afterOne.find((meeting) => meeting.name === 'morning')!.createdAt.toISOString()).toBe(first.createdAt.toISOString())

		// The last transcription goes too; the meeting remains, with the same date and place.
		expect(await deleteMeetingVariant(morning.meetingFolder, first.variants[0]!.id)).toBe(true)
		const afterLast = await listMeetings('/projects')
		expect(afterLast.map((meeting) => meeting.name)).toEqual(['noon', 'morning'])
		const meeting = afterLast.find((candidate) => candidate.name === 'morning')!
		expect(meeting.variants).toHaveLength(0)
		expect(meeting.createdAt.toISOString()).toBe(first.createdAt.toISOString())
	})

	it('orders same-day meetings by creation time with a folder tiebreak', async () => {
		await saveMeeting('older-day', new Date(2026, 7, 25, 10, 0, 0))
		await saveMeeting('early', new Date(2026, 7, 26, 9, 0, 0))
		await saveMeeting('late', new Date(2026, 7, 26, 16, 0, 0))
		// Identical creation times: the folder name alone decides, deterministically.
		const tied = new Date(2026, 7, 26, 16, 0, 0)
		await saveMeeting('alpha', tied)
		await saveMeeting('beta', tied)

		const meetings = await listMeetings('/projects')

		expect(meetings.map((meeting) => meeting.name)).toEqual(['late', 'beta', 'alpha', 'early', 'older-day'])
	})

	it('keeps the canonical meeting creation time when a duplicate is merged into it', async () => {
		const canonicalFolder = '/projects/dup-b-20260826-120000'
		const donorFolder = '/projects/dup-a-20260826-100000'
		const canonicalCreatedAt = '2026-08-26T09:00:00.000Z'
		addDirectory(`${canonicalFolder}/transcripts`)
		addDirectory(`${donorFolder}/transcripts`)
		disk.files.set(
			`${canonicalFolder}/meeting.json`,
			JSON.stringify({
				version: 1,
				id: 'meeting-canonical',
				name: 'dup',
				sourcePath: '/user/dup.mp3',
				captureDate: '2026-08-26',
				createdAt: canonicalCreatedAt,
				activeVariantId: 'canonical-v',
				variants: [{ id: 'canonical-v', createdAt: '2026-08-26T12:00:00.000Z', modelPath: null, file: 'canonical-v.vibe.json' }],
			}),
		)
		disk.files.set(
			`${donorFolder}/meeting.json`,
			JSON.stringify({
				version: 1,
				id: 'meeting-donor',
				name: 'dup',
				sourcePath: '/user/dup.mp3',
				captureDate: '2026-08-26',
				// Later than the canonical meeting's: the donor must not overwrite it on merge.
				createdAt: '2026-08-26T20:00:00.000Z',
				activeVariantId: 'donor-v',
				variants: [{ id: 'donor-v', createdAt: '2026-08-26T10:00:00.000Z', modelPath: null, file: 'donor-v.vibe.json' }],
			}),
		)
		disk.files.set(
			`${donorFolder}/transcripts/donor-v.vibe.json`,
			JSON.stringify({
				version: 1,
				name: 'dup',
				sourcePath: '/user/dup.mp3',
				createdAt: '2026-08-26T10:00:00.000Z',
				segments: [{ start: 0, stop: 100, text: 'Hi' }],
			}),
		)

		const meetings = await listMeetings('/projects')

		expect(meetings).toHaveLength(1)
		expect(meetings[0]?.variants).toHaveLength(2)
		expect(meetings[0]?.folder).toBe(canonicalFolder)
		expect(meetings[0]?.createdAt.toISOString()).toBe(canonicalCreatedAt)
	})

	it('backfills a legacy index without createdAt from its oldest variant', async () => {
		const folder = '/projects/legacy-20260820-090000'
		const oldest = '2026-08-20T09:00:00.000Z'
		const newer = '2026-08-21T11:30:00.000Z'
		addDirectory(`${folder}/transcripts`)
		disk.files.set(
			`${folder}/meeting.json`,
			JSON.stringify({
				version: 1,
				id: 'meeting-legacy',
				name: 'legacy',
				sourcePath: '/user/legacy.mp3',
				captureDate: '2026-08-20',
				activeVariantId: 'newer',
				variants: [
					{ id: 'newer', createdAt: newer, modelPath: null, file: 'newer.vibe.json' },
					{ id: 'oldest', createdAt: oldest, modelPath: null, file: 'oldest.vibe.json' },
				],
			}),
		)

		const index = await readMeetingIndex(folder)
		expect(index?.createdAt).toBe(oldest)
		// The normalized index was written back, so the next read no longer has to derive it.
		expect(JSON.parse(disk.files.get(`${folder}/meeting.json`) as string).createdAt).toBe(oldest)

		const [meeting] = await listMeetings('/projects')
		expect(meeting!.createdAt.toISOString()).toBe(oldest)
		// Deleting the newest variant leaves the meeting dated by its oldest transcription.
		expect(await deleteMeetingVariant(folder, 'newer')).toBe(true)
		const [after] = await listMeetings('/projects')
		expect(after!.createdAt.toISOString()).toBe(oldest)
	})
})

describe('meeting video', () => {
	async function savedMeeting() {
		disk.files.set('/user/standup.mp3', new Uint8Array([1, 2, 3]))
		const saved = expectSaved(
			await saveTranscript({
				name: 'standup',
				sourcePath: '/user/standup.mp3',
				projectsPath: '/projects',
				createdAt: created,
				segments: [{ start: 0, stop: 100, text: 'Hello' }],
			}),
		)
		expect(saved).not.toBeNull()
		return saved!
	}

	it('moves the finished MP4 into the meeting folder and stores its path', async () => {
		const saved = await savedMeeting()
		disk.files.set('/projects/Video 1.mp4', new Uint8Array([9, 9]))

		const attached = await attachMeetingVideo(saved.meetingFolder, '/projects/Video 1.mp4')

		expect(attached).toBe(`${saved.meetingFolder}/video.mp4`)
		// The projects root no longer holds a stray copy.
		expect(disk.files.has('/projects/Video 1.mp4')).toBe(false)
		expect(disk.files.has(attached!)).toBe(true)
		expect((await readMeetingIndex(saved.meetingFolder))?.videoPath).toBe(attached)
		// The list carries the path, so the pane can offer playback.
		expect((await listMeetings('/projects'))[0]?.videoPath).toBe(attached)
	})

	it('keeps the video path across a meeting rename', async () => {
		const saved = await savedMeeting()
		disk.files.set(`${saved.meetingFolder}/video.mp4`, new Uint8Array([9]))
		const attached = await attachMeetingVideo(saved.meetingFolder, `${saved.meetingFolder}/video.mp4`)

		const renamed = await renameMeeting(saved.meetingFolder, 'Weekly sync')

		expect(renamed).not.toBeNull()
		expect(renamed!.videoPath).toBe(`${renamed!.folder}/video.mp4`)
		expect(disk.files.has(`${renamed!.folder}/video.mp4`)).toBe(true)
		expect(renamed!.videoPath).not.toBe(attached)
	})

	it('reports failure without recording a path when the video cannot be moved', async () => {
		const saved = await savedMeeting()

		expect(await attachMeetingVideo(saved.meetingFolder, '/projects/missing.mp4')).toBeNull()
		expect((await readMeetingIndex(saved.meetingFolder))?.videoPath).toBeUndefined()
	})

	it('refuses the projects root so the caller cannot leave the video there', async () => {
		await savedMeeting()
		disk.files.set('/projects/Video 1.mp4', new Uint8Array([9, 9]))

		// The projects root has no meeting index: passing it must fail loudly rather than record a
		// path outside a meeting, which is exactly the defect the caller had.
		expect(await attachMeetingVideo('/projects', '/projects/Video 1.mp4')).toBeNull()
		expect(disk.files.has('/projects/Video 1.mp4')).toBe(true)
	})

	it('deleting an unavailable variant succeeds without its record file', async () => {
		disk.files.set('/user/standup.mp3', new Uint8Array([1, 2, 3]))
		const saved = expectSaved(
			await saveTranscript({
				name: 'standup',
				sourcePath: '/user/standup.mp3',
				projectsPath: '/projects',
				createdAt: created,
				segments: [{ start: 0, stop: 100, text: 'Hello' }],
			}),
		)
		const variant = (await listMeetings('/projects'))[0]!.variants[0]!
		const record = await variantRecordPath(saved!.meetingFolder, variant)
		expect(disk.files.has(record)).toBe(true)

		// The record file is gone while the index entry remains: removing the entry succeeds
		// instead of reporting a failure for a file that is already gone.
		disk.files.delete(record)
		expect(await deleteMeetingVariant(saved!.meetingFolder, variant.id)).toBe(true)
		const meetings = await listMeetings('/projects')
		expect(meetings).toHaveLength(1)
		expect(meetings[0]!.variants).toHaveLength(0)
	})
})

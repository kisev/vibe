import { beforeEach, describe, expect, it, vi } from 'vitest'

const disk = vi.hoisted(() => ({
	files: new Map<string, string>(),
}))

vi.mock('@tauri-apps/api/path', async () => {
	const path = await import('node:path')
	return {
		appConfigDir: async () => '/config',
		join: async (...parts: string[]) => path.posix.join(...parts),
	}
})

vi.mock('@tauri-apps/plugin-fs', () => ({
	exists: async (path: string) => disk.files.has(path),
	readTextFile: async (path: string) => {
		const value = disk.files.get(path)
		if (value === undefined) throw new Error(`missing: ${path}`)
		return value
	},
	writeTextFile: async (path: string, value: string) => {
		disk.files.set(path, value)
	},
	rename: async (source: string, target: string) => {
		const value = disk.files.get(source)
		if (value === undefined) throw new Error(`missing: ${source}`)
		disk.files.set(target, value)
		disk.files.delete(source)
	},
	remove: async (path: string) => {
		disk.files.delete(path)
	},
}))

import {
	addSample,
	capSamples,
	createProfile,
	decodeEmbedding,
	deleteProfile,
	emptyProfiles,
	encodeEmbedding,
	MAX_SAMPLES_PER_PROFILE,
	mergeProfiles,
	parseProfiles,
	profilesPath,
	renameProfile,
	saveProfiles,
	serializeProfiles,
	type SpeakerProfilesFile,
	type SpeakerSample,
} from './speaker-profiles'

function sample(index: number, recordedAt = new Date(2026, 0, 1 + index).toISOString()): SpeakerSample {
	return { ...encodeEmbedding([index, index + 1, index + 2]), recordedAt }
}

function profileFile(): SpeakerProfilesFile {
	return {
		version: 1,
		profiles: [
			{ id: 'a', name: 'Анна', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', samples: [sample(1)] },
			{ id: 'b', name: 'Boris', createdAt: '2026-01-02T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z', samples: [sample(2)] },
		],
	}
}

describe('embedding encoding', () => {
	it('round-trips f32 values through base64', () => {
		const values = [0, 0.5, -0.25, 0.125, 1.0, -1.0, 1e-6]
		const encoded = encodeEmbedding(values)
		const decoded = decodeEmbedding({ ...encoded, recordedAt: '' })
		expect(decoded).not.toBeNull()
		for (let index = 0; index < values.length; index += 1) {
			expect(decoded![index]).toBeCloseTo(values[index], 6)
		}
	})

	it('rejects a payload whose width disagrees with dims', () => {
		const encoded = encodeEmbedding([1, 2, 3])
		expect(decodeEmbedding({ ...encoded, dims: 4, recordedAt: '' })).toBeNull()
		expect(decodeEmbedding({ embedding: 'not base64!', dims: 1, recordedAt: '' })).toBeNull()
	})
})

describe('file serialization', () => {
	it('round-trips through serialize/parse', () => {
		const original = profileFile()
		const parsed = parseProfiles(serializeProfiles(original))
		expect(parsed).toEqual(original)
	})

	it('reads a corrupt document as no profiles', () => {
		expect(parseProfiles('{"profiles": [')).toEqual(emptyProfiles())
		expect(parseProfiles('[]')).toEqual(emptyProfiles())
	})

	it('drops a broken profile but keeps the healthy ones', () => {
		const text = JSON.stringify({
			version: 1,
			profiles: [
				{ id: 'a', name: 'Анна', createdAt: 'x', updatedAt: 'x', samples: [] },
				{ id: 'b', name: '', createdAt: 'x', updatedAt: 'x', samples: [] },
				{ id: 'c', name: 'Cara', createdAt: 'x', updatedAt: 'x', samples: [{ embedding: 'bad', dims: 3, recordedAt: 'x' }] },
			],
		})
		const parsed = parseProfiles(text)
		expect(parsed.profiles.map((profile) => profile.id)).toEqual(['a', 'c'])
		expect(parsed.profiles[1].samples).toEqual([])
	})

	it('keeps only the newest samples under the cap', () => {
		const samples = Array.from({ length: MAX_SAMPLES_PER_PROFILE + 5 }, (_, index) => sample(index))
		const capped = capSamples(samples)
		expect(capped).toHaveLength(MAX_SAMPLES_PER_PROFILE)
		// The newest recordedAt is the last generated index.
		expect(capped[0].recordedAt).toBe(sample(MAX_SAMPLES_PER_PROFILE + 4).recordedAt)
	})
})

describe('profiles file io', () => {
	beforeEach(() => disk.files.clear())

	it('saves and loads a profile file atomically', async () => {
		const file = createProfile(emptyProfiles(), { name: 'Анна', embedding: [1, 2, 3], id: 'a', now: new Date('2026-01-01') })
		await saveProfiles(file)
		const path = await profilesPath()
		expect(disk.files.has(path)).toBe(true)
		expect(disk.files.has(`${path}.tmp`)).toBe(false)
		const { loadProfiles } = await import('./speaker-profiles')
		expect(await loadProfiles()).toEqual(file)
	})

	it('returns no profiles when the file is missing or corrupt', async () => {
		const { loadProfiles } = await import('./speaker-profiles')
		expect(await loadProfiles()).toEqual(emptyProfiles())
		disk.files.set(await profilesPath(), '{broken')
		expect(await loadProfiles()).toEqual(emptyProfiles())
	})
})

describe('profile mutations', () => {
	it('creates exactly one profile for a new name', () => {
		const file = createProfile(emptyProfiles(), { name: ' Анна ', embedding: [1, 2, 3], id: 'a', now: new Date('2026-01-01') })
		expect(file.profiles).toHaveLength(1)
		expect(file.profiles[0].name).toBe('Анна')
		expect(file.profiles[0].samples).toHaveLength(1)
	})

	it('renames without touching the embeddings', () => {
		const before = profileFile()
		const after = renameProfile(before, 'a', 'Anna', new Date('2026-02-01'))
		expect(after.profiles[0].name).toBe('Anna')
		expect(after.profiles[0].samples).toEqual(before.profiles[0].samples)
	})

	it('merges the loser into the survivor and drops it', () => {
		const before = profileFile()
		const after = mergeProfiles(before, 'a', 'b', new Date('2026-02-01'), 'Анна Борисовна')
		expect(after.profiles).toHaveLength(1)
		expect(after.profiles[0].id).toBe('a')
		expect(after.profiles[0].name).toBe('Анна Борисовна')
		expect(after.profiles[0].samples).toHaveLength(2)
	})

	it('adds a sample and updates the timestamp', () => {
		const before = profileFile()
		const after = addSample(before, 'a', [9, 9, 9], new Date('2026-03-01'))
		expect(after.profiles[0].samples).toHaveLength(2)
		expect(after.profiles[0].updatedAt).toBe('2026-03-01T00:00:00.000Z')
	})

	it('deletes a profile', () => {
		const after = deleteProfile(profileFile(), 'a')
		expect(after.profiles.map((profile) => profile.id)).toEqual(['b'])
	})
})

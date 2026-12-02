import { describe, expect, it } from 'vitest'
import {
	CATALOG,
	asrCatalog,
	availability,
	catalogFileOf,
	defaultQuant,
	diarizationFileFor,
	embeddingFileFor,
	engineAtLeast,
	identityKey,
	matchInstalled,
	mergeCatalogs,
	providerName,
	providerOf,
	sizeMb,
	vadCatalog,
	vadFileFor,
	vadFilenameFor,
	VIBE_PICK_IDS,
	type CatalogData,
	type CatalogModel,
} from './catalog'

const handyTwins = CATALOG.models.filter((m) => m.id === 'parakeet-tdt-0.6b-v3')
const vibeTwins = CATALOG.models.filter((m) => m.id === 'vibe-parakeet-tdt-0.6b-v3')

describe('mergeCatalogs', () => {
	it('keeps same-named models from different providers as distinct entries', () => {
		expect(handyTwins).toHaveLength(1)
		expect(vibeTwins).toHaveLength(1)
		expect(handyTwins[0].repository).toBe('handy-computer/parakeet-tdt-0.6b-v3-gguf')
		expect(vibeTwins[0].repository).toBe('vibe-app/parakeet-tdt-0.6b-v3-gguf')
	})

	it('produces unique identity keys for every file', () => {
		// A VAD entry may name a model another entry publishes (Nemotron-3 serves as
		// the diarizer and the VAD); every other file is published by one entry.
		const keys = CATALOG.models.filter((m) => m.role !== 'vad').flatMap((m) => Object.entries(m.files).map(([quant]) => identityKey(m, quant)))
		expect(new Set(keys).size).toBe(keys.length)
	})

	it("keeps a VAD entry that aliases another entry's file", () => {
		const vad = CATALOG.models.find((m) => m.id === 'nemotron-3-vad')
		expect(vad?.role).toBe('vad')
		expect(vadFileFor('nemotron-3-vad')?.file.filename).toBe('nemotron-3-diarization-Q8_0.gguf')
		expect(vadCatalog().map((m) => m.id)).toEqual(['vibe-silero-vad-6.2.0', 'nemotron-3-vad'])
	})

	it('falls back to the default VAD when the stored id names no entry', () => {
		// The same rule the diarization role follows: a stale id names the entry a request
		// actually sends, so the page marks that file and the gate downloads it.
		expect(vadFileFor('retired-vad')?.file.filename).toBe('nemotron-3-diarization-Q8_0.gguf')
		expect(vadFileFor(null)?.entry.id).toBe('nemotron-3-vad')
		expect(vadFilenameFor('retired-vad')).toBe('nemotron-3-diarization-Q8_0.gguf')
		expect(vadFilenameFor('vibe-silero-vad-6.2.0')).toBe('ggml-silero-v6.2.0.bin')
	})

	it('drops a vibe entry whose files the handy layer already carries', () => {
		const twin: CatalogModel = {
			...vibeTwins[0],
			id: 'dup',
			repository: handyTwins[0].repository,
			revision: handyTwins[0].revision,
			files: handyTwins[0].files,
		}
		const handy = { schema: 2, models: [handyTwins[0]], results: {} } as unknown as CatalogData
		const merged = mergeCatalogs(handy, { schema: 2, models: [twin] })
		expect(merged.models.map((m) => m.id)).toEqual([handyTwins[0].id])
	})

	it('filters the settings catalog to loadable ASR entries', () => {
		expect(asrCatalog().every((m) => m.role === 'asr')).toBe(true)
		expect(asrCatalog().length).toBeLessThan(CATALOG.models.length)
		// Legacy .bin containers and engine-ahead families stay in the data but never in the chooser.
		expect(asrCatalog().every((m) => Object.values(m.files).every((f) => f.filename.endsWith('.gguf')))).toBe(true)
		expect(asrCatalog().every((m) => engineAtLeast(m.minEngine))).toBe(true)
	})
})

describe('availability', () => {
	it('marks GGUF files of supported engine versions as available', () => {
		const model = CATALOG.models.find((m) => m.id === 'parakeet-tdt-0.6b-v3')!
		expect(availability(model, 'Q8_0')).toEqual({ ok: true })
	})

	it('marks a family ahead of the bundled engine with its requirement', () => {
		const ahead: CatalogModel = { ...vibeTwins[0], id: 'ahead', minEngine: '9.9.9' }
		expect(availability(ahead, 'Q4_K_M')).toEqual({ ok: false, reason: 'engine', requirement: '9.9.9' })
	})

	it('marks legacy .bin ASR files with the format requirement', () => {
		// The vibe layer no longer carries .bin entries, so exercise the format gate with an inline fixture.
		const legacy: CatalogModel = {
			...vibeTwins[0],
			id: 'inline-legacy-bin',
			files: { F16: { filename: 'ggml-tiny.bin', size: 77_700_000, sha256: '0'.repeat(64) } },
		}
		expect(availability(legacy, 'F16')).toEqual({ ok: false, reason: 'format', requirement: 'GGUF' })
		expect(asrCatalog({ schema: 2, models: [legacy], results: {} })).toEqual([])
	})

	it('compares dot versions numerically', () => {
		expect(engineAtLeast('0.4.1')).toBe(true)
		expect(engineAtLeast('0.4.2')).toBe(true)
		expect(engineAtLeast('1.0', '0.4.1')).toBe(false)
		expect(engineAtLeast('0.2.4', '0.4.1')).toBe(true)
	})
})

describe('presentation helpers', () => {
	it('matches an installed file to its catalog entry', () => {
		// The -he file is vibe-only; the base parakeet quants are shared with the handy layer.
		const hebrew = CATALOG.models.find((m) => m.id === 'vibe-parakeet-tdt-0.6b-v3-he')!
		const match = matchInstalled('parakeet-tdt-0.6b-v3-he-q8_0.gguf')
		expect(match?.model).toBe(hebrew)
		expect(match?.quant).toBe('Q8_0')
		expect(matchInstalled('parakeet-tdt-0.6b-v3-Q4_K_M.gguf')?.model.id).toBe('parakeet-tdt-0.6b-v3')
		// A manual download the catalog does not know simply matches nothing.
		expect(matchInstalled('somebody-elses-model.bin')).toBeUndefined()
	})

	it('maps repository owners to provider display names', () => {
		expect(providerName('vibe-app/x')).toBe('Vibe')
		expect(providerName('handy-computer/y')).toBe('Handy')
		expect(providerName('someone-else/z')).toBe('someone-else')
	})

	it('attributes the official vibe picks to Vibe wherever the files live', () => {
		// Every picked id must still exist in the loadable catalog; one that
		// left upstream would silently stop matching, so pin all twelve.
		for (const id of VIBE_PICK_IDS) {
			const model = asrCatalog().find((m) => m.id === id)
			expect(model, id).toBeDefined()
			expect(providerOf(model!)).toBe('Vibe')
			// The hosting origin stays handy — the pick changes the label only.
			expect(model!.repository).toMatch(/^handy-computer\//)
		}
		// A non-picked handy entry keeps its owner-derived name, and the
		// vibe-app entries reach Vibe through the owner map as before.
		expect(providerOf(CATALOG.models.find((m) => m.id === 'canary-180m-flash')!)).toBe('Handy')
		expect(providerOf(CATALOG.models.find((m) => m.id === 'vibe-parakeet-tdt-0.6b-v3')!)).toBe('Vibe')
		// The Vibe provider carries exactly the fifteen ASR entries: twelve
		// picks plus the three vibe-app mirrors.
		expect(asrCatalog().filter((m) => providerOf(m) === 'Vibe')).toHaveLength(15)
		// A pick id with no catalog row behind it stays inert: the pure
		// function still answers, the catalog listing never shows a ghost.
		expect(providerOf({ id: 'whisper-tiny', repository: 'handy-computer/whisper-tiny-gguf' })).toBe('Vibe')
		expect(asrCatalog().filter((m) => m.id === 'whisper-tiny')).toHaveLength(1)
	})

	it('prefers Q8_0 as the default quantization and falls back along the ladder', () => {
		const multi = CATALOG.models.find((m) => Object.keys(m.files).includes('Q8_0'))!
		expect(defaultQuant(multi)).toBe('Q8_0')
		const single = vibeTwins[0]
		expect(defaultQuant(single)).toBe('Q4_K_M')
	})

	it('names the file an entry means, preferring the shipped quantization', () => {
		const multi = CATALOG.models.find((m) => Object.keys(m.files).includes('Q8_0'))!
		expect(catalogFileOf(multi)).toBe(multi.files[defaultQuant(multi)])
		const embedding = CATALOG.models.find((m) => m.role === 'embedding')!
		// Embeddings prefer F16 for fidelity, not the catalog-wide Q8_0.
		expect(catalogFileOf(embedding)?.filename).toBe('titanet-large-F16.gguf')
	})

	it('resolves a role selection to the entry and file a request names', () => {
		expect(diarizationFileFor('diar_streaming_sortformer_4spk-v2.1')?.file.filename).toBe('diar_streaming_sortformer_4spk-v2.1-Q8_0.gguf')
		// A stale diarization id falls back to the default entry, as the request does.
		expect(diarizationFileFor('retired-model')?.entry.id).toBe('nemotron-3-diarization')
		// An unknown embedding id resolves nothing: the request sends no model.
		expect(embeddingFileFor('retired-model')).toBeUndefined()
		expect(embeddingFileFor('nvidia-titanet-large')?.file.filename).toBe('titanet-large-F16.gguf')
	})

	it('renders sizes in megabytes', () => {
		expect(sizeMb(485425536)).toBe(485)
		expect(sizeMb(885098)).toBe(1)
	})
})

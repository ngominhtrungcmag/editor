/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { aiff, decode, expectedValues, wav } from './aiff.fixture';
import { importFiles, saveAssetAs } from './browser';
import { GLB_MIME, probeGlb } from './glb';
import { triangleGlb } from './glb.fixture';
import { detectMimeType } from './probe';
import { hashBlob } from './hash';
import { AssetLibrary } from './library';

import type { Spec } from './aiff.fixture';
import type { ProjectFS } from './fs';

function memoryFS(): ProjectFS & { files: Map<string, Blob> } {
	const files = new Map<string, Blob>();
	return {
		files,
		readManifest: async () => null,
		writeManifest: async () => { },
		list: async () => [],
		stat: async (source) => {
			const blob = files.get(source);
			return blob ? { size: blob.size, mtime: 0 } : null;
		},
		file: async (source) => new File([files.get(source)!], source.split('/').pop()!, { lastModified: 0 }),
		write: async (path, data) => { files.set(path, data); },
		remove: async (path) => { files.delete(path); },
	};
}

const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

it('reports missing local media after loading, clearing it when the source returns', async () => {
	const fs = memoryFS();
	const clip = { id: 'clip', source: '/external/clip.mov', path: 'clip.mov', type: 'VIDEO', mimeType: 'video/quicktime' };
	fs.readManifest = async () => ({ version: 1, assets: [clip, { ...clip, id: 'remote', source: 'https://example.com/film.mov', path: 'film.mov' }] });
	const library = new AssetLibrary(fs);
	await library.load();
	expect(library.missingMedia().map(asset => asset.source)).toEqual([clip.source]);
	fs.files.set(clip.source, new Blob());
	await library.load();
	expect(library.missingMedia()).toEqual([]);
	await library.dispose();
});

function trackedFS() {
	const fs = memoryFS();
	let manifest: unknown = null;
	const tracked = Object.assign(fs, {
		reads: 0,
		readManifest: async () => manifest,
		writeManifest: async (next: unknown) => { manifest = next; },
		file: async (source: string) => {
			tracked.reads++;
			return new File([fs.files.get(source)!], source.split('/').pop()!, { lastModified: 0 });
		},
	});
	return tracked;
}

it('keeps byte-identical imports from separate source files identifiable after reopening', async () => {
	const fs = trackedFS();
	const file = aiff({ layout: { compression: 'twos', bits: 16 }, channels: 1, rate: 22050, frames: 6000 });
	fs.files.set('assets/blender/first.aiff', file);
	fs.files.set('assets/blender/revised.aiff', file);
	const library = new AssetLibrary(fs);
	const imports = await library.import([...fs.files.keys()], { folder: 'blender', keepSourceIdentity: true });
	expect(imports.failed).toEqual([]);
	expect(new Set(imports.assets.map((asset) => asset.id)).size).toBe(2);
	const [first] = (await library.import(['assets/blender/first.aiff'], { keepSourceIdentity: true })).assets;
	expect(first).toBe(library.bySource('assets/blender/first.aiff'));
	await library.dispose();
	const reopened = new AssetLibrary(fs);
	await reopened.load();
	expect(reopened.get('blender/first.aiff')?.id).toBe(first?.id);
	expect(reopened.get('blender/revised.aiff')?.id).toBeTruthy();
	expect(reopened.get('blender/revised.aiff')?.id).not.toBe(first?.id);
	await reopened.dispose();
});

describe('an AIFF in the library', () => {
	afterEach(() => vi.unstubAllGlobals());

	const spec: Spec = { layout: { compression: 'twos', bits: 16 }, channels: 1, rate: 22050, frames: 6000 };

	it('is an audio asset that decoders read and the library identifies by the file the user has', async () => {
		const fs = memoryFS();
		const library = new AssetLibrary(fs);
		const file = aiff(spec);

		const asset = await library.store(file, { name: 'say.aiff' });

		expect(asset).toMatchObject({ type: 'AUDIO', mimeType: 'audio/aiff', sampleRate: 22050, channels: 1, path: 'say.aiff' });
		expect(asset.type === 'AUDIO' && asset.duration).toBeCloseTo(6000 / 22050, 5);
		expect(asset.id).toBe(await hashBlob(file));
		expect(asset.stat).toEqual(await fs.stat('assets/say.aiff'));
		expect((await decode(await asset.handle.getFile())).values).toEqual(expectedValues(spec));
	});

	it('is copied out as the bytes the user has, not the view decoders read', async () => {
		const library = new AssetLibrary(memoryFS());
		const file = aiff(spec);

		const asset = await library.store(file, { name: 'say.aiff' });

		expect(await bytesOf(await asset.handle.getOriginal())).toEqual(await bytesOf(file));
		expect((await asset.handle.getFile()).size).not.toBe(file.size);
	});

	it('is saved as the bytes the user has when the user saves a copy', async () => {
		const library = new AssetLibrary(memoryFS());
		const file = aiff(spec);
		const asset = await library.store(file, { name: 'say.aiff' });
		const written: Uint8Array[] = [];
		vi.stubGlobal('window', {
			showSaveFilePicker: async () => ({
				createWritable: async () => new WritableStream<Uint8Array>({ write: (chunk) => { written.push(chunk); } }),
			}),
		});

		expect(await saveAssetAs(asset)).toBe(true);

		const saved = new Uint8Array(written.reduce((n, chunk) => n + chunk.length, 0));
		let at = 0;
		for (const chunk of written) {
			saved.set(chunk, at);
			at += chunk.length;
		}
		expect(saved).toEqual(await bytesOf(file));
	});

	it('is one asset however often it is stored', async () => {
		const library = new AssetLibrary(memoryFS());

		const first = await library.store(aiff(spec), { name: 'say.aiff' });
		const second = await library.store(aiff(spec), { name: 'again.aiff' });

		expect(second).toBe(first);
	});

	it('is taken back from the manifest without reading the file, and still decodes', async () => {
		const fs = trackedFS();
		const before = new AssetLibrary(fs);
		const stored = await before.store(aiff(spec), { name: 'say.aiff' });
		await before.flush();
		const library = new AssetLibrary(fs);

		const reads = fs.reads;
		await library.load();

		expect(fs.reads).toBe(reads);
		const revived = library.get('say.aiff');
		expect(revived?.id).toBe(stored.id);
		expect(revived?.mimeType).toBe('audio/aiff');
		expect((await decode(await revived!.handle.getFile())).values).toEqual(expectedValues(spec));
		expect(await bytesOf(await revived!.handle.getOriginal())).toEqual(await bytesOf(aiff(spec)));
	});

	const refusals: [string, Spec, string][] = [
		['ima4', { ...spec, layout: { compression: 'ima4', bits: 16 } }, "AIFF-C compression 'ima4' (IMA 4:1) is not one the editor reads"],
		['ulaw', { ...spec, layout: { compression: 'ulaw', bits: 16 } }, "AIFF-C compression 'ulaw' (μ-Law 2:1) is not one the editor reads"],
		['alaw', { ...spec, layout: { compression: 'alaw', bits: 16 } }, "AIFF-C compression 'alaw' (alaw 2:1) is not one the editor reads"],
		['sowt at 24 bits', { ...spec, layout: { compression: 'sowt', bits: 24 } }, "AIFF-C compression 'sowt' (little-endian) at 24 bits is not one the editor reads"],
		['no COMM', { ...spec, omit: 'COMM' }, 'it has no COMM chunk'],
		['no SSND', { ...spec, omit: 'SSND' }, 'it has no SSND chunk'],
	];

	it.each(refusals)('is refused for %s, naming why', async (_name, refused, reason) => {
		const library = new AssetLibrary(memoryFS());
		await expect(library.store(aiff(refused), { name: 'old.aiff' })).rejects.toThrow(new Error(`Unsupported file: old.aiff: ${reason}`));
	});

	it('resolves at a URL whose server says audio/x-aiff, and decodes', async () => {
		const urlSpec: Spec = { layout: { compression: null, bits: 24 }, channels: 2, rate: 48000, frames: 5000 };
		const file = aiff(urlSpec);
		vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) =>
			new Response(init?.method === 'HEAD' ? null : file, { headers: { 'Content-Type': 'audio/x-aiff' } }));
		const library = new AssetLibrary(memoryFS());

		const asset = await library.resolve('https://example.com/loop.aiff');

		expect(asset).toMatchObject({ type: 'AUDIO', mimeType: 'audio/aiff', sampleRate: 48000, channels: 2, transient: true });
		expect(asset.id).toBe(await hashBlob(file));
		expect((await decode(await asset.handle.getFile())).values).toEqual(expectedValues(urlSpec));
		expect(await bytesOf(await asset.handle.getOriginal())).toEqual(await bytesOf(file));
	});

	it('is refused at a URL for the same reasons, naming the URL', async () => {
		const file = aiff({ ...spec, layout: { compression: 'ima4', bits: 16 } });
		vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) =>
			new Response(init?.method === 'HEAD' ? null : file, { headers: { 'Content-Type': 'audio/aiff' } }));
		const library = new AssetLibrary(memoryFS());

		await expect(library.resolve('https://example.com/old.aiff')).rejects.toThrow(
			"Unsupported resource: https://example.com/old.aiff: AIFF-C compression 'ima4' (IMA 4:1) is not one the editor reads",
		);
	});
});

describe('a WAV in the library', () => {
	it('is recorded as it always was, and read and copied out as the same file', async () => {
		const library = new AssetLibrary(memoryFS());
		const file = wav({ layout: { compression: 'sowt', bits: 16 }, channels: 1, rate: 16000, frames: 4000 });

		const { handle, ...record } = await library.store(file, { name: 'tone.wav' });

		expect(record).toEqual({
			id: await hashBlob(file),
			type: 'AUDIO',
			path: 'tone.wav',
			source: 'assets/tone.wav',
			createdAt: expect.any(String),
			mimeType: 'audio/wav',
			stat: { size: file.size, mtime: 0 },
			duration: 0.25,
			sampleRate: 16000,
			channels: 1,
		});
		expect(await bytesOf(await handle.getFile())).toEqual(await bytesOf(file));
		expect(await bytesOf(await handle.getOriginal())).toEqual(await bytesOf(file));
	});
});

describe('binary glTF models', () => {
	it('imports a dropped GLB, retains its original bytes and reopens it from the manifest', async () => {
		const fs = trackedFS();
		const glb = triangleGlb();
		expect(await detectMimeType(glb)).toBe(GLB_MIME);
		fs.files.set('/models/test.GLB', glb);
		fs.pathOf = file => '/models/' + file.name;
		const library = new AssetLibrary(fs);
		const report = await importFiles(library, [await fs.file('/models/test.GLB')], 'models');
		expect(report.failed).toEqual([]);
		expect(report.assets).toMatchObject([{ type: 'MODEL', mimeType: GLB_MIME, meshes: 1, animations: 0 }]);
		await library.dispose();

		const reopened = new AssetLibrary(fs);
		await reopened.load();
		const model = reopened.get('models/test.GLB')!;
		expect(model).toMatchObject({ type: 'MODEL', id: report.assets[0]!.id });
		expect(await bytesOf(await model.handle.getOriginal())).toEqual(await bytesOf(glb));
		await reopened.dispose();
	});

	it('scans assets and reports nested import failures without dropping supported siblings', async () => {
		const fs = memoryFS();
		fs.files.set('assets/models/triangle.glb', triangleGlb());
		fs.files.set('assets/models/broken.glb', new Blob(['not a model']));
		fs.list = async path => {
			if (path === 'assets') return [{ kind: 'directory', name: 'models', mtime: 0, size: 0 }];
			if (path !== 'assets/models') return [];
			return ['triangle.glb', 'broken.glb'].map(name => ({ kind: 'file', name, mtime: 0, size: 0 }));
		};
		const library = new AssetLibrary(fs);
		await library.load();
		expect(library.list()).toMatchObject([{ type: 'MODEL', path: 'models/triangle.glb' }]);
		await library.dispose();
		const fresh = new AssetLibrary(fs);
		const report = await fresh.import(['assets']);
		expect(report.assets).toMatchObject([{ type: 'MODEL' }]);
		expect(report.failed).toMatchObject([{ source: 'assets/models/broken.glb' }]);
		expect(report.failed[0]!.error.message).toContain('glTF 2.0');
		await fresh.dispose();
	});

	it('rejects truncated containers, external dependencies and wrong glTF versions', async () => {
		await expect(probeGlb(triangleGlb().slice(0, -1))).rejects.toThrow(/length/);
		await expect(probeGlb(triangleGlb({ buffers: [{ byteLength: 100 }] }))).rejects.toThrow(/truncated/);
		await expect(probeGlb(triangleGlb({ images: [{ uri: 'texture.png' }] }))).rejects.toThrow(/embed/);
		await expect(probeGlb(triangleGlb({ asset: { version: '1.0' } }))).rejects.toThrow(/glTF 2.0/);
	});
});

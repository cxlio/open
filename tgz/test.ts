import { spec } from '@cxl/spec';
import tgz, { untarStream, untar, type Options } from './index.js';

const decode = (buffer: Uint8Array) => new TextDecoder().decode(buffer);

export default spec('tgz', it => {
	const blob = (d: string) =>
		fetch(d).then(r => {
			if (!r.body) throw "invalid fetch';";
			return r.body;
		});

	it.should('extract empty file', async a => {
		const tar = await blob(
			`data:application/x-tar;base64,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`,
		);
		const files = await untarStream(tar);
		a.equal(files.length, 0);
	});

	it.should('extract empty buffer', async a => {
		const tar = await fetch(
			`data:application/x-tar;base64,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`,
		).then(r => r.arrayBuffer());
		const files = await untar(new Uint8Array(tar));
		a.equal(files.length, 0);
	});

	it.should('load a tgz file with a single file', async a => {
		const tar = await blob(
			`data:application/octet-stream;base64,H4sIAAAAAAAAA+3OQQoCQQxE0aw9RZ9Akk5m+jyNiAiiMBPB46sg4kbExSDCf5taVC0qt3PaOi8py9GbMeKe1gZ9zYcQixbmWttQRc3dRym64Ken85x9KkV2+37c9OlwerP71P8pq7769QcAAAAAAAAAAAAAAAAAwPeuu6dI0wAoAAA=`,
		);
		const files = await tgz(tar);
		a.equal(files.length, 1);
		a.equal(files[0]?.path, 'test1.txt');
		a.equal(files[0]?.content.byteLength, 4);
		a.equal(files[0]?.content && decode(files[0].content), '123\n');
	});

	const longNameTar = async (data: string) => {
		const compressed = await blob(`data:application/gzip;base64,${data}`);
		const stream = compressed.pipeThrough(new DecompressionStream('gzip'));
		return new Uint8Array(await new Response(stream).arrayBuffer());
	};

	const asciiTar = () =>
		longNameTar(
			'H4sIAAAAAAAC/+3UQQrCMBBA0TlKTtBO2nSy9QC5RBciUkhBK3h8KQVxU6iL6CL/bRKGQBbhp2mb9pTmfEnXPEkZutlb1Uf/3m/zGIcgLskPPO7LeHNOKjX+iaCa91+jthB2+1ftPv6CXrRXG0yc0n9x80QDNcvn51L6ju/6X8+Z+Y7+6R8AAAAAAAAAAAAAcNQLCAjsGgAoAAA=',
		);

	const chunksOf = (tar: Uint8Array, size: number) =>
		new ReadableStream<Uint8Array>({
			start(controller) {
				for (let i = 0; i < tar.length; i += size)
					controller.enqueue(tar.subarray(i, i + size));
				controller.close();
			},
		});

	const encoder = new TextEncoder();
	const checksum = (entry: Uint8Array) => {
		entry.fill(32, 148, 156);
		const sum = entry.subarray(0, 512).reduce((n, byte) => n + byte, 0);
		entry.set(encoder.encode(sum.toString(8).padStart(6, '0') + '\0 '), 148);
	};

	const setPrefix = (header: Uint8Array, prefix: string) => {
		header.set(encoder.encode('ustar\x0000'), 257);
		header.set(encoder.encode(prefix), 345);
		checksum(header);
	};

	it.should('extract thousands of empty files followed by binary data', async a => {
		const count = 5000;
		const sentinel = [0, 255, 42];
		const tar = new Uint8Array((count + 4) * 512);
		const paths = Array.from({ length: count }, (_, i) => `file${i}`);
		paths.push('sentinel');
		paths.forEach((path, i) => {
			const header = tar.subarray(i * 512, (i + 1) * 512);
			header.set(encoder.encode(path));
			header.set(encoder.encode(i === count ? '00000000003' : '00000000000'), 124);
			header.set(encoder.encode('00000000000'), 136);
			header[156] = 48;
			setPrefix(header, '');
		});
		tar.set(sentinel, (count + 1) * 512);

		for (const files of [
			await untar(Buffer.from(tar)),
			await untar(tar),
			await untarStream(chunksOf(tar, tar.length)),
			await untarStream(chunksOf(tar, 16384)),
		]) {
			a.equal(files.length, count + 1);
			a.ok(files.every((file, i) => file.path === paths[i]));
			a.ok(files.slice(0, count).every(file => !file.content.length));
			a.equalValues(Array.from(files[count]?.content ?? []), sentinel);
		}
	});

	const configTar = (...prefixes: string[]) => {
		const tar = new Uint8Array(1024 * (prefixes.length + 1));
		prefixes.forEach((prefix, i) => {
			const entry = tar.subarray(i * 1024);
			entry.set(encoder.encode('config.json'));
			entry.set(encoder.encode('00000000001'), 124);
			entry.set(encoder.encode('00000000000'), 136);
			entry[156] = 48;
			setPrefix(entry, prefix);
			entry[512] = 'abc'.charCodeAt(i);
		});
		return tar;
	};

	it.should('release the input after extraction without cancelling', async a => {
		let cancelled = 0;
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(configTar('first'));
				controller.close();
			},
			cancel() { cancelled++; },
		});
		const files = await untarStream(stream);
		a.equalValues(files.map(f => [f.path, ...f.content]), [['first/config.json', 97]]);
		a.equal(cancelled, 0);
		a.equal(stream.locked, false);
	});

	it.should('release the input and preserve a read failure', async a => {
		const failure = new Error('read failed');
		const stream = new ReadableStream<Uint8Array>({
			start(controller) { controller.error(failure); },
		});
		const error = await untarStream(stream).catch((e: unknown) => e);
		a.ok(error === failure);
		a.equal(stream.locked, false);
	});

	it.should('release the input after a truncated header at EOF', async a => {
		const stream = chunksOf(Uint8Array.of(97), 1);
		const error = await untarStream(stream).catch((e: unknown) => e);
		a.ok(error instanceof Error && error.message === 'Truncated tar header');
		a.equal(stream.locked, false);
	});

	it.should('cancel and release open input on checksum failure', async a => {
		let reason: unknown;
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				const tar = configTar('bad');
				tar[0] = 0;
				controller.enqueue(tar.subarray(0, 512));
			},
			cancel(error) { reason = error; },
		});
		const error = await untarStream(stream).catch((e: unknown) => e);
		a.ok(error instanceof Error && /checksum/i.test(error.message));
		a.ok(reason === error);
		a.equal(stream.locked, false);
	});

	for (const reject of [false, true]) {
		it.should(`cancel malformed open input and preserve the parse error (cancel rejects: ${reject})`, async a => {
			let cancelled = 0;
			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					const header = new Uint8Array(512);
					header[0] = 97;
					checksum(header);
					controller.enqueue(header);
				},
				cancel() {
					cancelled++;
					if (reject) return Promise.reject(new Error('cancel failed'));
				},
			});
			const error = await untarStream(stream).catch((e: unknown) => e);
			a.ok(error instanceof Error && error.message === 'Invalid entry content size');
			a.equal(cancelled, 1);
			a.equal(stream.locked, false);
		});
	}

	const paxTar = (
		records: string,
		type = 'x',
		files = configTar('first', 'second'),
	) => {
		const data = encoder.encode(records);
		const offset = 512 + Math.ceil(data.length / 512) * 512;
		const tar = new Uint8Array(offset + files.length);
		tar.set(encoder.encode('PaxHeader'));
		tar.set(encoder.encode(data.length.toString(8)), 124);
		tar[156] = type.charCodeAt(0);
		checksum(tar);
		tar.set(data, 512);
		tar.set(files, offset);
		return tar;
	};

	const namedTar = (...paths: string[]) => {
		const tar = configTar(...paths.map(() => ''));
		paths.forEach((path, i) => {
			const name = tar.subarray(i * 1024, i * 1024 + 100);
			name.fill(0);
			name.set(encoder.encode(path));
			checksum(tar.subarray(i * 1024));
		});
		return tar;
	};

	for (const [name, extract] of [
		['untar', untar],
		['fragmented untarStream', (tar: Uint8Array) => untarStream(chunksOf(tar, 2))],
	] as const) {
		it.should(`reject invalid UTF-8 in effective filenames with ${name}`, async a => {
			const collision = namedTar('a.txt', 'b.txt');
			for (const [offset, byte] of [[0, 233], [1024, 232]] as const) {
				collision[offset] = collision[offset + 512] = byte;
				checksum(collision.subarray(offset));
			}
			const prefix = configTar('dir');
			prefix[345] = 255;
			checksum(prefix);
			const long = paxTar('long', 'L');
			long[512] = 255;
			const pax = paxTar('10 path=a\n');
			pax[520] = 255;
			for (const tar of [collision, prefix, long, pax]) {
				const error = await extract(tar).catch((e: unknown) => e);
				a.ok(error instanceof Error && error.message === 'Invalid UTF-8 filename');
			}
		});

		it.should(`ignore invalid metadata and truncated fallback names with ${name}`, async a => {
			const fallback = namedTar('x'.repeat(100));
			fallback[99] = 195;
			checksum(fallback);
			const pax = paxTar('10 note=a\n12 path=ok!\n', 'x', fallback);
			pax[520] = 255;
			for (const tar of [pax, paxTar('ok!\0', 'L', fallback)]) {
				tar[0] = 255;
				checksum(tar);
				const files = await extract(tar);
				a.equalValues(files.map(f => [f.path, ...f.content]), [['ok!', 97]]);
			}
		});

		it.should(`distinguish literal U+FFFD and names starting with U+FEFF with ${name}`, async a => {
			const files = await extract(namedTar('a.txt', '\uFEFFa.txt', '\uFFFDa.txt'));
			a.equalValues(files.map(f => [f.path, ...f.content]), [
				['a.txt', 97], ['\uFEFFa.txt', 98], ['\uFFFDa.txt', 99],
			]);
		});

		it.should(`retain an empty file named only U+FEFF with ${name}`, async a => {
			const tar = namedTar('\uFEFF', 'after');
			tar.set(encoder.encode('00000000000'), 124);
			checksum(tar);
			tar.copyWithin(512, 1024);
			const files = await extract(tar);
			a.equalValues(files.map(f => [f.path, ...f.content]), [
				['\uFEFF'], ['after', 98],
			]);
		});

		it.should(`preserve leading U+FEFF in USTAR prefixes and GNU long names with ${name}`, async a => {
			const long = '\uFEFF' + 'x'.repeat(110);
			const prefixed = await extract(configTar('\uFEFFdir'));
			const extended = await extract(paxTar(long + '\0', 'L', namedTar('short')));
			a.equal(prefixed[0]?.path, '\uFEFFdir/config.json');
			a.equal(extended[0]?.path, long);
		});
	}

	const binaryTar = (size: number) => {
		const offset = 512 + Math.ceil(size / 512) * 512;
		const sentinel = configTar('sentinel');
		const tar = new Uint8Array(offset + sentinel.length);
		tar.set(configTar('binary').subarray(0, 512));
		tar.set(encoder.encode(size.toString(8).padStart(11, '0')), 124);
		tar.set(encoder.encode((1704067200).toString(8)), 136);
		checksum(tar);
		for (let i = 0; i < size; i++) tar[512 + i] = i ^ (i >> 16);
		tar.set(sentinel, offset);
		return tar;
	};

	it.should('preserve a fragmented binary file and its successor', async a => {
		const size = 4 * 1024 * 1024 + 37;
		const tar = binaryTar(size);
		const expected = await untar(tar);
		const files = await untarStream(chunksOf(tar, 16381));
		a.equal(files.length, 2);
		for (const [i, file] of files.entries()) {
			const reference = expected[i];
			a.ok(reference);
			if (!reference) continue;
			a.equal(file.path, reference.path);
			a.equal(file.lastModified.getTime(), reference.lastModified.getTime());
			a.equal(file.content.length, reference.content.length);
			a.ok(file.content.every((byte, j) => byte === reference.content[j]));
		}
		for (const end of [size >> 1, 512 + size]) {
			const error = await untarStream(chunksOf(tar.subarray(0, end), 16384))
				.catch((e: unknown) => e);
			a.ok(error instanceof Error && error.message === 'Truncated file');
		}
	});

	it.should('extract padded content from a reused one-byte buffer', async a => {
		const size = 32768 + 37;
		const tar = binaryTar(size);
		const extract = (end: number) => {
			const chunk = new Uint8Array(1);
			let offset = 0;
			return untarStream(new ReadableStream({
				pull(controller) {
					chunk[0] = tar[offset++] ?? 0;
					controller.enqueue(chunk);
					if (offset === end) controller.close();
				},
			}, { highWaterMark: 0 }));
		};
		const files = await extract(tar.length);
		a.equal(files.length, 2);
		a.equal(files[0]?.content.length, size);
		a.ok(files[0]?.content.every((byte, i) => byte === tar[512 + i]));
		a.equal(files[1]?.path, 'sentinel/config.json');
		a.equal(files[1]?.content[0], 97);
		const error = await extract(512 + size).catch((e: unknown) => e);
		a.ok(error instanceof Error && error.message === 'Truncated file');
	});

	it.should('snapshot fragments before the producer reuses a buffer', async a => {
		const tar = binaryTar(2048);
		for (let i = 1; i <= 4; i++) tar.fill(i, i * 512, (i + 1) * 512);
		const chunk = new Uint8Array(512);
		let offset = 0;
		const files = await untarStream(new ReadableStream({
			pull(controller) {
				chunk.set(tar.subarray(offset, offset + 512));
				controller.enqueue(chunk);
				offset += 512;
				if (offset === tar.length) controller.close();
			},
		}, { highWaterMark: 0 }));
		a.equal(files[0]?.content.length, 2048);
		a.ok(files[0]?.content.every((byte, i) => byte === tar[512 + i]));
	});

	it.should('copy a body following a split header in a reused Buffer', async a => {
		const tar = binaryTar(512);
		const chunk = Buffer.alloc(768);
		let offset = 0;
		const files = await untarStream(new ReadableStream({
			pull(controller) {
				const part = tar.subarray(offset, offset + (offset ? 768 : 256));
				chunk.set(part);
				controller.enqueue(chunk.subarray(0, part.length));
				offset += part.length;
				if (offset === tar.length) controller.close();
			},
		}, { highWaterMark: 0 }));
		a.equal(files[0]?.content.length, 512);
		a.ok(files[0]?.content.every((byte, i) => byte === tar[512 + i]));
	});

	it.should('check all fragments of a partial header at EOF', async a => {
		const tar = configTar('first').subarray(0, 1324);
		const extract = () => untarStream(chunksOf(tar, 100));
		a.equalValues((await extract()).map(f => f.path), ['first/config.json']);
		tar[1024] = 1;
		const error = await extract().catch((e: unknown) => e);
		a.ok(error instanceof Error && error.message === 'Truncated tar header');
	});

	const adapters = [
		['untar', untar],
		['untarStream', (tar: Uint8Array, options?: Options) => untarStream(chunksOf(tar, 137), options)],
		['tgz', (tar: Uint8Array, options?: Options) =>
			tgz(chunksOf(tar, 137).pipeThrough(new CompressionStream('gzip')), options)],
	] as const;
	const extractors = (tar: Uint8Array) =>
		adapters.map(([, extract]) => () => extract(tar));

	it.should('propagate stream and gzip failures after the end marker', async a => {
		const failure = new Error('input failed');
		const stream = new ReadableStream<Uint8Array>({
			start(controller) { controller.enqueue(new Uint8Array(1024)); },
			pull(controller) { controller.error(failure); },
		});
		a.ok(await untarStream(stream).catch((e: unknown) => e) === failure);
		a.equal(stream.locked, false);

		const compressed = chunksOf(new Uint8Array(32768), 137)
			.pipeThrough(new CompressionStream('gzip'));
		const gzip = new Uint8Array(await new Response(compressed).arrayBuffer());
		const error = await tgz(chunksOf(gzip.slice(0, -1), 17)).catch((e: unknown) => e);
		a.ok(error instanceof Error);
	});

	const file = (path: string, value = 'abc') => {
		const entry = namedTar(path).slice(0, 1024);
		entry[134] = 51;
		entry.set(encoder.encode(value), 512);
		checksum(entry);
		return entry;
	};

	const link = (path: string, target: string, type = '1') => {
		const entry = namedTar(path).slice(0, 512);
		entry[134] = 48;
		entry[146] = 55;
		entry[156] = type.charCodeAt(0);
		entry.set(encoder.encode(target), 157);
		checksum(entry);
		return entry;
	};

	const enabled = { hardLinks: true };
	for (const [name, extract] of adapters) {
		it.should(`only emit hard links on request via ${name}`, async a => {
			const tar = Buffer.concat([
				file('original.txt'), link('alias.txt', 'original.txt'),
				link('sym', 'original.txt', '2'), file('later.txt'),
			]);
			for (const options of [undefined, { hardLinks: false }])
				a.equalValues((await extract(tar, options)).map(f => f.path), ['original.txt', 'later.txt']);
			const files = await extract(tar, enabled);
			a.equalValues(files.map(f => [f.path, decode(f.content), f.lastModified.getTime()]), [
				['original.txt', 'abc', 0], ['alias.txt', 'abc', 7000], ['later.txt', 'abc', 0],
			]);
			a.ok(files[0]?.content === files[1]?.content);
		});

		it.should(`resolve long GNU and PAX hard links via ${name}`, async a => {
			const target = 't'.repeat(600);
			const alias = link('fallback', 'missing');
			for (const [original, hard] of [
				[paxTar(target + '\0', 'L', file('short')),
					paxTar('alias\0', 'L', paxTar(target + '\0', 'K', alias))],
				[paxTar(`610 path=${target}\n`, 'x', file('short')),
					paxTar(`614 linkpath=${target}\n14 path=alias\n12 mtime=42\n`, 'x', alias)],
			] as const) {
				const tar = Buffer.concat([original, hard, file('later', 'xyz'), link('next', 'later')]);
				const files = await extract(tar, enabled);
				a.equalValues(files.map(f => [f.path, decode(f.content)]), [
					[target, 'abc'], ['alias', 'abc'], ['later', 'xyz'], ['next', 'xyz'],
				]);
				a.equal(files[1]?.lastModified.getTime(), hard[156] === 76 ? 7000 : 42000);
				a.equal(files[2]?.lastModified.getTime(), 0);
			}
		});

		it.should(`resolve only earlier archive entries via ${name}`, async a => {
			const tar = Buffer.concat([
				file('source'), link('first', 'source'), file('source', 'xyz'),
				link('chain', 'first'), link('latest', 'source'),
			]);
			const files = await extract(tar, enabled);
			a.equalValues(files.map(f => decode(f.content)), ['abc', 'abc', 'xyz', 'abc', 'xyz']);
			const missing = link('alias', 'source');
			for (const input of [missing, Buffer.concat([missing, file('source')])]) {
				const error = await extract(input, enabled).catch((e: unknown) => e);
				a.ok(error instanceof Error && error.message === 'Missing hard link target: source');
			}
		});
	}

	for (const [name, extract] of adapters) {
		it.should(`stop at two zero headers via ${name}`, async a => {
			const first = namedTar('README.md');
			const second = namedTar('package.json');
			const tar = new Uint8Array(first.length + second.length);
			tar.set(first);
			tar.set(second, first.length);
			const entries = async () => (await extract(tar)).map(f => [f.path, ...f.content]);
			a.equalValues(await entries(), [['README.md', 97]]);
			tar[first.length] = 0;
			a.equalValues(await entries(), [['README.md', 97]]);
			tar.set(second, first.length - 512);
			a.equalValues(await entries(), [['README.md', 97], ['package.json', 97]]);
		});

		it.should(`keep two zero blocks in file content via ${name}`, async a => {
			const tar = new Uint8Array(3584);
			tar.set(namedTar('zeros').subarray(0, 512));
			tar.set(encoder.encode('00000002000'), 124);
			checksum(tar);
			tar.set(namedTar('next'), 1536);
			const files = await extract(tar);
			a.equalValues(files.map(f => f.path), ['zeros', 'next']);
			a.equal(files[0]?.content.length, 1024);
			a.ok(files[0]?.content.every(byte => !byte));
		});

		it.should(`skip GNU volume labels via ${name}`, async a => {
			const control = namedTar('first', 'second');
			const second = control.subarray(1024);
			second.set(encoder.encode('00000000042'), 136);
			checksum(second);
			const tar = new Uint8Array(512 + control.length);
			tar.set(encoder.encode('release'));
			tar[156] = 'V'.charCodeAt(0);
			tar.set(encoder.encode('ustar  '), 257);
			checksum(tar);
			tar.set(control, 512);

			const entries = async (data: Uint8Array) =>
				(await extract(data)).map(f => [f.path, f.lastModified.getTime(), ...f.content]);
			const expected = await entries(control);
			a.equal(expected.length, 2);
			a.equalValues(await entries(tar), expected);

			tar[0] = 65;
			const damaged = await extract(tar).catch((e: unknown) => e);
			a.ok(damaged instanceof Error && damaged.message === 'Invalid tar header checksum');

			control.fill(0, 124, 136);
			checksum(control);
			const invalid = await extract(control).catch((e: unknown) => e);
			a.ok(invalid instanceof Error && invalid.message === 'Invalid entry content size');
		});

		it.should(`reject damaged tar headers via ${name}`, async a => {
			const tar = namedTar('first', 'second');
			const files = await extract(tar);
			a.equalValues(files.map(f => [f.path, ...f.content]), [['first', 97], ['second', 98]]);
			for (const offset of [0, 134, 1024, 1024 + 134, 148]) {
				const damaged = tar.slice();
				damaged[offset] = offset === 148 ? 56 : 48;
				const error = await extract(damaged).catch((e: unknown) => e);
				a.ok(error instanceof Error && /checksum/i.test(error.message));
			}
			const metadata = paxTar('16 path=renamed\n');
			metadata[0] = 0;
			const error = await extract(metadata).catch((e: unknown) => e);
			a.ok(error instanceof Error && /checksum/i.test(error.message));
		});

		for (const stored of [0, 1]) {
			it.should(`reject GNU type S with ${stored} stored bytes via ${name}`, async a => {
				const ordinary = namedTar('before', 'after');
				const sparse = new Uint8Array(stored ? 1024 : 512);
				sparse.set(encoder.encode('3'));
				sparse.set(encoder.encode('0000000000' + stored), 124);
				sparse.set(encoder.encode('00000000000'), 136);
				sparse[156] = 83;
				sparse.set(encoder.encode('ustar  '), 257);
				if (stored) {
					sparse.set(encoder.encode('00000000000'), 386);
					sparse.set(encoder.encode('00000000001'), 398);
					sparse[512] = 99;
				}
				sparse.set(encoder.encode('00000040000'), 386 + stored * 24);
				sparse.set(encoder.encode('00000000000'), 398 + stored * 24);
				sparse.set(encoder.encode('00000040000'), 483);
				checksum(sparse);

				const tar = new Uint8Array(ordinary.length + sparse.length);
				tar.set(ordinary.subarray(0, 1024));
				tar.set(sparse, 1024);
				tar.set(ordinary.subarray(1024), 1024 + sparse.length);
				const error = await extract(tar).catch((e: unknown) => e);
				a.ok(error instanceof Error && /unsupported.*sparse/i.test(error.message));

				const files = await extract(ordinary);
				a.equalValues(files.map(f => [f.path, ...f.content]),
					[['before', 97], ['after', 98]]);
			});
		}

		for (const [version, records] of [
			['0.0', '22 GNU.sparse.size=10\n26 GNU.sparse.numblocks=1\n23 GNU.sparse.offset=9\n25 GNU.sparse.numbytes=1\n'],
			['0.1', '22 GNU.sparse.size=10\n26 GNU.sparse.numblocks=1\n21 GNU.sparse.name=3\n22 GNU.sparse.map=9,1\n'],
			['1.0', '22 GNU.sparse.major=1\n22 GNU.sparse.minor=0\n21 GNU.sparse.name=3\n26 GNU.sparse.realsize=10\n'],
		] as const) {
			it.should(`reject GNU PAX sparse ${version} with ${name}`, async a => {
				const entry = namedTar(version === '0.0' ? '3' : './GNUSparseFile.1/3');
				if (version === '1.0') {
					entry.set(encoder.encode('00000001001'), 124);
					entry.set(encoder.encode('1\n9\n1\n'), 512);
					entry[1024] = 97;
					checksum(entry);
				}
				const sparse = paxTar(records, 'x', entry);
				const tar = new Uint8Array(1024 + sparse.length);
				tar.set(namedTar('before').subarray(0, 1024));
				tar.set(sparse, 1024);
				const error = await extract(tar).catch((e: unknown) => e);
				a.ok(error instanceof Error && /unsupported.*sparse/i.test(error.message));
			});
		}

		it.should(`preserve ordinary PAX entries resembling sparse files with ${name}`, async a => {
			const path = './GNUSparseFile.1/3';
			const tar = paxTar('19 VENDOR.sparse=1\n12 mtime=42\n', 'x', namedTar(path));
			const files = await extract(tar);
			a.equalValues(files.map(f => [f.path, f.lastModified.getTime(), ...f.content]),
				[[path, 42000, 97]]);
		});

		it.should(`extract embedded dots with ${name}`, async a => {
			const path = 'reports/2025..2026.md';
			const long = 'a'.repeat(110) + '..txt';
			for (const [tar, first, second] of [
				[namedTar(path, 'AGENTS.md'), path, 'AGENTS.md'],
				[configTar('v..2', 'second'), 'v..2/config.json', 'second/config.json'],
				[paxTar('13 path=a..b\n'), 'a..b', 'second/config.json'],
				[paxTar(long + '\0', 'L'), long, 'second/config.json'],
			] as const) {
				const files = await extract(tar);
				a.equalValues(
					files.map(f => [f.path, ...f.content]),
					[[first, 97], [second, 98]],
				);
			}
		});

		it.should(`reject parent segments with ${name}`, async a => {
			for (const path of [
				'..', '../a', 'a/../b', 'a/..',
				'..\\a', 'a\\..\\b', 'a\\..', 'a\\../b',
			]) {
				const error = await extract(namedTar(path)).catch((e: unknown) => e);
				a.ok(error instanceof Error && error.message === `Invalid path: ${path}`);
			}
		});

		it.should(`reject incomplete entry headers with ${name}`, async a => {
			const tar = configTar('first', 'second');
			for (const end of [1, 1025, 1124, 1535]) {
				const error = await extract(tar.slice(0, end)).catch((e: unknown) => e);
				a.ok(error instanceof Error && error.message === 'Truncated tar header');
			}
		});

		it.should(`require a member after local metadata with ${name}`, async a => {
			const eof = new Uint8Array();
			const global = paxTar('19 comment=release\n', 'g', eof);
			const afterMarker = configTar('', 'later');
			afterMarker.fill(0, 0, 1024);
			for (const tar of [
				paxTar('16 path=renamed\n', 'x', eof),
				paxTar('16 path=renamed\n', 'X', eof),
				paxTar('19 comment=release\n', 'x', eof),
				paxTar('name\0', 'L', eof),
				paxTar('target\0', 'K', eof),
				paxTar('name\0', 'L', paxTar('target\0', 'K', global)),
				paxTar('16 path=renamed\n', 'x', afterMarker),
			]) {
				const error = await extract(tar).catch((e: unknown) => e);
				a.ok(error instanceof Error && error.message === 'Truncated tar header');
			}
			a.equal((await extract(global)).length, 0);
			const link = configTar('').slice(0, 512);
			link[124 + 10] = 48;
			link[156] = 50;
			checksum(link);
			a.equal((await extract(paxTar('target\0', 'K', link))).length, 0);
		});

		it.should(`accept clean EOF and zero padding with ${name}`, async a => {
			const tar = configTar('first', 'second');
			const expected = [['first/config.json', 97], ['second/config.json', 98]];
			for (const [end, count] of [[0, 0], [1024, 1], [2048 + 100, 2], [tar.length, 2]] as const) {
				const files = await extract(tar.slice(0, end));
				a.equalValues(
					files.map(f => [f.path, ...f.content]),
					expected.slice(0, count),
				);
			}
		});
	}

	it.should('preserve USTAR modification dates including epoch zero', async a => {
		const tar = configTar('recent', 'epoch');
		tar.set(encoder.encode((1704067200).toString(8)), 136);
		checksum(tar);
		const compressed = chunksOf(tar, 137).pipeThrough(new CompressionStream('gzip'));
		const gzip = new Uint8Array(await new Response(compressed).arrayBuffer());
		for (const files of [
			await untar(tar),
			await untarStream(chunksOf(tar, 137)),
			await tgz(chunksOf(gzip, 17)),
		])
			a.equalValues(
				files.map(f => f.lastModified.getTime()),
				[Date.UTC(2024, 0, 1), 0],
			);
	});

	const globalComment = `613 comment=${'a'.repeat(600)}\n`;
	for (const [name, extract] of adapters) {
		it.should(`apply Solaris X metadata only to the next file with ${name}`, async a => {
			const entries = namedTar('alias', 'next');
			['hello', 'world'].forEach((value, i) => {
				const entry = entries.subarray(i * 1024);
				entry.set(encoder.encode(value.length.toString(8).padStart(11, '0')), 124);
				entry.set(encoder.encode(value), 512);
				checksum(entry);
			});
			for (const prefix of ['', globalComment]) {
				const tar = paxTar(prefix + '17 path=real.txt\n13 mtime=123\n', 'X', entries);
				const files = await extract(tar);
				a.equalValues(
					files.map(f => [f.path, decode(f.content), f.lastModified.getTime()]),
					[['real.txt', 'hello', 123000], ['next', 'world', 0]],
				);
			}
		});

		it.should(`reject truncated Solaris X metadata with ${name}`, async a => {
			const tar = paxTar(globalComment, 'X');
			for (const end of [1025, 1535]) {
				const error = await extract(tar.slice(0, end)).catch((e: unknown) => e);
				a.ok(error instanceof Error && error.message === 'Truncated PAX header');
			}
		});
	}

	for (const [comment, entries, firstPath] of [
		['19 comment=release\n', configTar('first', 'second'), 'first/config.json'],
		[globalComment, paxTar('16 path=renamed\n'), 'renamed'],
	] as const) {
		it.should(`extract files after ${comment.length} bytes of global PAX metadata`, async a => {
			const tar = paxTar(comment, 'g', entries);
			const compressed = chunksOf(tar, 137).pipeThrough(new CompressionStream('gzip'));
			const gzip = new Uint8Array(await new Response(compressed).arrayBuffer());
			for (const files of [
				await untar(tar),
				await untarStream(chunksOf(tar, 137)),
				await tgz(chunksOf(gzip, 17)),
			])
				a.equalValues(
					files.map(f => [f.path, ...f.content]),
					[[firstPath, 97], ['second/config.json', 98]],
				);
		});
	}

	const timedEntries = () => {
		const entries = configTar('first', 'second', 'third');
		for (let i = 0; i < 3; i++) {
			entries[i * 1024 + 146] = 55;
			checksum(entries.subarray(i * 1024));
		}
		return entries;
	};

	const gnuEntries = () => {
		const entries = timedEntries();
		entries.fill(0xff, 136, 148);
		entries.set([0x80, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0], 1024 + 136);
		checksum(entries);
		checksum(entries.subarray(1024));
		return entries;
	};

	it.should('decode signed GNU base-256 times alongside octal times', async a => {
		const tar = gnuEntries();
		const compressed = chunksOf(tar, 137).pipeThrough(new CompressionStream('gzip'));
		const gzip = new Uint8Array(await new Response(compressed).arrayBuffer());
		for (const files of [
			await untar(tar),
			await untarStream(chunksOf(tar, 137)),
			await tgz(chunksOf(gzip, 137)),
		])
			a.equalValues(
				files.map(f => [f.path, ...f.content, f.lastModified.getTime()]),
				[['first/config.json', 97, -1000], ['second/config.json', 98, 8589934592000],
					['third/config.json', 99, 7000]],
			);
	});

	it.should('continue after out-of-range GNU times without truncating them', async a => {
		const tar = gnuEntries();
		tar[137] = 0;
		tar[1024 + 137] = 1;
		checksum(tar);
		checksum(tar.subarray(1024));
		const files = await untar(tar);
		a.ok(Number.isNaN(files[0]?.lastModified.getTime()));
		a.ok(Number.isNaN(files[1]?.lastModified.getTime()));
		a.equal(files[2]?.lastModified.getTime(), 7000);
	});

	it.should('resume global PAX mtime after a local override only within this archive', async a => {
		const entries = gnuEntries();
		const local = paxTar('12 mtime=42\n', 'x', entries.slice(1024));
		const tar = paxTar('17 mtime=123.456\n', 'g',
			new Uint8Array([...entries.subarray(0, 1024), ...local]));
		for (const [, extract] of adapters) {
			const files = await extract(tar);
			a.equalValues(
				files.map(f => [f.path, ...f.content, f.lastModified.getTime()]),
				[['first/config.json', 97, 123456], ['second/config.json', 98, 42000],
					['third/config.json', 99, 123456]],
			);
			files[0]?.lastModified.setTime(0);
			a.equal(files[2]?.lastModified.getTime(), 123456);
		}
		a.equal((await untar(entries))[0]?.lastModified.getTime(), -1000);
	});

	it.should('delete an inherited PAX mtime for only the next file', async a => {
		const entries = timedEntries();
		const local = paxTar('10 mtime=\n', 'x', entries.slice(1024));
		const tar = paxTar('12 mtime=42\n', 'g',
			new Uint8Array([...entries.subarray(0, 1024), ...local]));
		for (const [, extract] of adapters) {
			const files = await extract(tar);
			a.equalValues(
				files.map(f => [f.path, ...f.content]),
				[['first/config.json', 97], ['second/config.json', 98], ['third/config.json', 99]],
			);
			a.equal(files[0]?.lastModified.getTime(), 42000);
			a.ok(Number.isNaN(files[1]?.lastModified.getTime()));
			a.equal(files[2]?.lastModified.getTime(), 42000);
		}
	});

	it.should('retain, replace and clear global PAX mtime', async a => {
		const entries = timedEntries();
		const cleared = paxTar('10 mtime=\n', 'g', entries.slice(2048));
		const zero = paxTar('11 mtime=0\n', 'g',
			new Uint8Array([...entries.subarray(1024, 2048), ...cleared]));
		const ignored = paxTar('16 path=renamed\n12 size=bad\n13 mtime=bad\n', 'g',
			new Uint8Array([...entries.subarray(0, 1024), ...zero]));
		const files = await untar(paxTar('11 mtime=1\n', 'g', ignored));
		a.equalValues(files.map(f => f.lastModified.getTime()), [1000, 0, 7000]);
		a.equal(files[0]?.path, 'first/config.json');
	});

	const longPath = 'é'.repeat(260) + '\nfile';
	for (const [records, time, path = 'first/config.json'] of [
		['11 mtime=1\n', 1000],
		[`17 mtime=123.456\n535 path=${longPath}\n11 atime=2\n`, 123456, longPath],
		['11 mtime=0\n', 0],
		['17 mtime=-1.2349\n', -1234],
		['16 mtime=1.0019\n', 1001],
		['11 atime=2\n', 7000],
		['13 mtime=bad\n', 7000],
		['23 mtime=8640000000001\n', 7000],
		['11 mtime=1\n', undefined],
	] as const) {
		it.should(`apply PAX metadata only to the next entry (expected ms: ${time ?? 'skipped'}, ${records.slice(0, 16).trim()})`, async a => {
			const entries = configTar('first', 'second');
			entries[146] = 55;
			entries[1024 + 146] = 50;
			checksum(entries.subarray(1024));
			if (time === undefined) {
				entries[156] = 53;
				entries[134] = 48;
				entries.copyWithin(512, 1024);
			}
			checksum(entries);
			const tar = paxTar(records, 'x', entries);
			const expected = [['second/config.json', 98, 2000]];
			if (time !== undefined) expected.unshift([path, 97, time]);
			for (const [, extract] of adapters) {
				const files = await extract(tar);
				a.equalValues(
					files.map(f => [f.path, ...f.content, f.lastModified.getTime()]),
					expected,
				);
			}
		});
	}

	const sizedTar = (content: Uint8Array, records: string) => {
		const files = configTar('first', 'second');
		const next = 512 + Math.ceil(content.length / 512) * 512;
		const entries = new Uint8Array(next + 1024);
		entries.set(files.subarray(0, 512));
		if (content.length) entries.set(encoder.encode('00000000000'), 124);
		checksum(entries);
		entries.set(content, 512);
		entries.set(files.subarray(1024, 2048), next);
		return paxTar(records, 'x', entries);
	};

	const listing = 'Yfile.txt\0'.repeat(10) + '\0';

	it.should('skip GNU incremental directories between regular files', async a => {
		for (const data of [listing, listing.repeat(12), '']) {
			const after = configTar('after');
			after.set(encoder.encode('00000000012'), 136);
			checksum(after);
			const directory = paxTar(data, 'D', after);
			const local = paxTar('13 path=dir/\n11 mtime=5\n', 'x', directory);
			const tar = new Uint8Array(1024 + local.length);
			tar.set(configTar('before').subarray(0, 1024));
			tar.set(local, 1024);
			for (const extract of extractors(tar))
				a.equalValues(
					(await extract()).map(f => [f.path, f.lastModified.getTime(), ...f.content]),
					[['before/config.json', 0, 97], ['after/config.json', 10000, 97]],
				);
		}
	});

	it.should('reject incomplete GNU directory listings and padding', async a => {
		const tar = configTar('before');
		tar.set(paxTar(listing, 'D', new Uint8Array()), 1024);
		for (const length of [100, 511])
			for (const extract of extractors(tar.subarray(0, 1536 + length))) {
				const error = await extract().catch((e: unknown) => e);
				a.ok(error instanceof Error && error.message === 'Truncated GNU directory');
			}
	});

	it.should('reject malformed octal sizes even after a valid file', async a => {
		for (const field of ['00000000018', '0000000001x', '-0000000001', '1\0x']) {
			const tar = configTar('first', 'invalid');
			const invalid = tar.subarray(1024);
			invalid.fill(0, 124, 136);
			invalid.set(encoder.encode(field), 124);
			invalid.set(encoder.encode('abc'), 512);
			checksum(invalid);
			for (const input of [invalid, tar])
				for (const extract of extractors(input)) {
					const error = await extract().catch((e: unknown) => e);
					a.ok(error instanceof Error && error.message === 'Invalid entry content size');
				}
		}
	});

	it.should('preserve padded octal sizes and the following member', async a => {
		for (const size of [0, 3])
			for (const field of [String(size).padStart(11, '0') + '\0', String(size).padStart(11) + ' ']) {
				const tar = binaryTar(size);
				tar.set(encoder.encode(field), 124);
				checksum(tar);
				for (const extract of extractors(tar))
					a.equalValues(
						(await extract()).map(f => [f.path, ...f.content]),
						[['binary/config.json', ...tar.slice(512, 512 + size)], ['sentinel/config.json', 97]],
					);
			}
	});

	const gnuSizedTar = (size: number, declared = size) => {
		const tar = binaryTar(size);
		tar.fill(declared < 0 ? 0xff : 0, 124, 136);
		if (declared >= 0) {
			tar[124] = 0x80;
			new DataView(tar.buffer).setBigUint64(128, BigInt(declared));
		}
		checksum(tar);
		return tar;
	};

	for (const size of [0, 513]) {
		it.should(`extract a GNU base-256 size of ${size} before an octal member`, async a => {
			const tar = gnuSizedTar(size);
			const content = tar.slice(512, 512 + size);
			for (const extract of extractors(tar))
				a.equalValues(
					(await extract()).map(f => [f.path, ...f.content]),
					[['binary/config.json', ...content], ['sentinel/config.json', 97]],
				);
		});
	}

	it.should('override a GNU size with PAX for one member only', async a => {
		const tar = paxTar('9 size=0\n', 'x', gnuSizedTar(0, 513));
		for (const extract of extractors(tar))
			a.equalValues(
				(await extract()).map(f => [f.path, ...f.content]),
				[['binary/config.json'], ['sentinel/config.json', 97]],
			);
	});

	it.should('reject negative or unsafe GNU sizes including padding overflow', async a => {
		for (const size of [-1, 2 ** 53, Number.MAX_SAFE_INTEGER])
			for (const extract of extractors(gnuSizedTar(0, size).slice(0, 512))) {
				const error = await extract().catch((e: unknown) => e);
				a.ok(error instanceof Error && error.message === 'Invalid entry content size');
			}
	});

	it.should('reject truncated GNU-sized content and padding', async a => {
		const tar = gnuSizedTar(513);
		for (const end of [1024, 1535])
			for (const extract of extractors(tar.slice(0, end))) {
				const error = await extract().catch((e: unknown) => e);
				a.ok(error instanceof Error && error.message === 'Truncated file');
			}
	});

	const contiguousTar = () =>
		longNameTar(
			'H4sIAAAAAAAC/+3VQQrCMBSE4XeUHiGxad95xEYUopEkIt7eWKELV26qQv5v84Zsshpmf0y5yLpMNTo33+r9VsOSrfY1q+mddCpfcM1lm+qX0qaDDyEKWpX9Lp6n/+m/2ue7WjdKZ+j/6m4xhYkaNMufLuX+8/1fsnWb4bX/yv4DAAAAAAAAAAAAAPCpBwoj51wAKAAA',
		);

	it.should('extract a contiguous file and its regular successor', async a => {
		const tar = await contiguousTar();
		for (const extract of extractors(tar.subarray(0, 2048)))
			a.equalValues(
				(await extract()).map(f => [f.path, decode(f.content), f.lastModified.getTime()]),
				[['first', 'hello', 123000], ['second', 'world', 456000]],
			);
	});

	it.should('extract an empty contiguous file', async a => {
		const tar = await contiguousTar();
		for (const extract of extractors(tar.subarray(2048)))
			a.equalValues(
				(await extract()).map(f => [f.path, f.content.length]),
				[['empty', 0]],
			);
	});

	it.should('reject truncated contiguous file content', async a => {
		const tar = await contiguousTar();
		for (const extract of extractors(tar.subarray(0, 516))) {
			const error = await extract().catch((e: unknown) => e);
			a.ok(error instanceof Error && error.message === 'Truncated file');
		}
	});

	for (const [content, records, path] of [
		[encoder.encode('abc'), '9 size=3\n', 'first/config.json'],
		[new Uint8Array(0), '9 size=0\n', 'first/config.json'],
		[new Uint8Array(513).fill(255), '16 path=renamed\n12 size=513\n', 'renamed'],
	] as const) {
		it.should(`apply PAX size ${content.length} only to the next file`, async a => {
			for (const extract of extractors(sizedTar(content, records)))
				a.equalValues(
					(await extract()).map(f => [f.path, ...f.content]),
					[[path, ...content], ['second/config.json', 98]],
				);
		});
	}

	it.should('reject truncated PAX-sized content and padding', async a => {
		const tar = sizedTar(encoder.encode('abc'), '9 size=3\n');
		for (const end of [1538, 2047])
			for (const extract of extractors(tar.slice(0, end))) {
				const error = await extract().catch((e: unknown) => e);
				a.ok(error instanceof Error && error.message === 'Truncated file');
			}
	});

	it.should('reject malformed and unsafe PAX sizes', async a => {
		for (const record of ['8 size=\n', '11 size=-1\n', '12 size=1.5\n', '25 size=9007199254740992\n']) {
			const error = await untar(paxTar(record)).catch((e: unknown) => e);
			a.ok(error instanceof Error && error.message === 'Invalid PAX record');
		}
	});

	it.should('reject traversal in a PAX path', async a => {
		const error = await untar(paxTar('13 path=../a\n')).catch((e: unknown) => e);
		a.ok(error instanceof Error && error.message === 'Invalid path: ../a');
	});

	it.should('reject incomplete PAX payloads and padding', async a => {
		for (const tar of [paxTar(`535 path=${longPath}\n`), paxTar(globalComment, 'g')])
			for (const end of [1025, 1535]) {
				const error = await untarStream(chunksOf(tar.slice(0, end), 137)).catch((e: unknown) => e);
				a.ok(error instanceof Error && error.message === 'Truncated PAX header');
			}
	});

	it.should('reject invalid PAX record lengths', async a => {
		for (const record of ['0 path=a\n', '99 path=a\n']) {
			const error = await untar(paxTar(record)).catch((e: unknown) => e);
			a.ok(error instanceof Error && error.message === 'Invalid PAX record');
		}
	});

	it.should('keep USTAR files with the same basename distinct', async a => {
		const first = 'a'.repeat(100);
		const second = 'b'.repeat(100);
		const tar = configTar(first, second, '');
		for (const [, extract] of adapters) {
			const files = await extract(tar);
			a.equalValues(
				files.map(f => [f.path, decode(f.content)]),
				[
					[first + '/config.json', 'a'],
					[second + '/config.json', 'b'],
					['config.json', 'c'],
				],
			);
		}
	});

	it.should('reject traversal in a USTAR prefix', async a => {
		const error = await untar(configTar('dir/..')).catch((e: unknown) => e);
		a.ok(error instanceof Error && error.message === 'Invalid path: dir/../config.json');
	});

	const longLink = 'H4sIAAAAAAAC/+3WQQ6DIBCFYY7CCRRUYNt9vYQm2DRtNLH2/lUXTUO66QI09f82M4HlzAu0vhtGL6JSM1tVa52Fdbn96Jdzp6wVUokEno+pGaUUB9UmmD/2K8uz/FQP/aW+9reI+f+S+3fmtdNh/p0phTyT/+iajZC8fbjHi/0P73/Ql9oUWsgixSIePf/d5MfN52+CXbCuqPj//cv8AQAAAAAAAAAAAKTxAvoW8bkAKAAA';
	for (const [length, archive] of [
		[120, longLink],
		[600, 'H4sIAAAAAAAC/+3WSw6CMBCA4R6lJ4AW+ti6l0tAAsZoIKl4f8HExDRuXLQ++L/NTNrlPDJdP0yhF0mphTPmHhdxXH+f8vXdK+eEVCKD62Vug5Rio7oM9cf3Ksqi3DXTeGiO4ynh/L+Y+0fUutbx/HurhNwz/8m1QAJs1t9wTrf237j/orzWttJCVjkadev7f5j78PH626gXnK8M9/+/1B8AAAAAAAAAAAD53AC4Cq38ACgAAA=='],
	] as const) {
		it.should(`skip GNU symlinks with a ${length}-byte target`, async a => {
			const tar = await longNameTar(archive);
			for (const files of [
				await untar(tar),
				await untarStream(chunksOf(tar, 137)),
				await tgz(chunksOf(Buffer.from(archive, 'base64'), 137)),
			])
				a.equalValues(
					files.map(f => [f.path, ...f.content]),
					['before', 'after'].map(name => [name, ...encoder.encode(name)]),
				);
		});
	}

	it.should('reject incomplete GNU long link payloads and padding', async a => {
		const tar = await longNameTar(longLink);
		for (const end of [3 * 512 + 34, 4 * 512 - 1]) {
			const error = await untarStream(chunksOf(tar.slice(0, end), 137)).catch((e: unknown) => e);
			a.ok(error instanceof Error && error.message === 'Truncated GNU long link');
		}
	});

	it.should('prefer GNU long names and ignore non-USTAR prefix bytes', async a => {
		const tar = await asciiTar();
		setPrefix(tar.subarray(1024), 'ignored');
		tar.set(encoder.encode('ignored'), 2048 + 345);
		checksum(tar.subarray(2048));
		const files = await untar(tar);
		a.equalValues(files.map(f => f.path), ['a'.repeat(120), 'next']);
	});

	for (const end of [1537, 2561, 3071]) {
		it.should(`reject a truncated file at byte ${end}`, async a => {
			const tar = (await asciiTar()).slice(0, end);
			for (const extract of [
				() => untar(tar),
				() => untarStream(chunksOf(tar, 100)),
				() => tgz(chunksOf(tar, 100).pipeThrough(new CompressionStream('gzip'))),
			]) {
				const error = await extract().catch((e: unknown) => e);
				a.ok(error instanceof Error && error.message === 'Truncated file');
			}
		});
	}

	it.should('accept EOF immediately after file padding', async a => {
		const files = await untar((await asciiTar()).slice(0, 3072));
		a.equalValues(
			files.map(f => [f.path, decode(f.content)]),
			[['a'.repeat(120), 'ok'], ['next', 'ok']],
		);
	});

	for (const { name, archive, chunks } of [
		{
			name: 'a'.repeat(120),
			archive: asciiTar,
			chunks: [100, 512, 560],
		},
		{
			name: 'a'.repeat(120) + 'é',
			archive: () =>
				longNameTar(
					'H4sIAAAAAAAC/+3UTQrCMBBA4TlKTtBOf5xsPUAu0YUUKaSgFbyS5/BiEgqCi4JdRBd53yZhCGQRXqq6qo9hjmM4x0ny0NXWqo3v3vt17v3BxAX5gdt1GS7OSaGGP3k+BIW8f4ra+n6zf9X28y/o1FL/Sv/ZzRMNlCye7kvuO/b1n86ZNS390z8AAAAAAAAAAAAA4FsvSkX9kgAoAAA=',
				),
			chunks: [512 + 121, 768],
		},
	]) {
		it.should(`preserve GNU long names across ${chunks.join(', ')} byte chunks`, async a => {
			const tar = await archive();
			for (const size of [tar.length, ...chunks]) {
				const files = await untarStream(chunksOf(tar, size));
				a.equalValues(
					files.map(f => [f.path, decode(f.content), f.lastModified.getTime()]),
					[[name, 'ok', 123000], ['next', 'ok', 124000]],
				);
			}
		});
	}

	it.should('reject a truncated GNU long name', async a => {
		const tar = await asciiTar();
		const error = await untar(tar.slice(0, 550)).catch((e: unknown) => e);
		a.ok(error instanceof Error);
	});

	it.should('load long filenames', async a => {
		const tar = await blob(
			`data:application/octet-stream;base64,H4sIAAAAAAAAA+3U0U6DMBQG4D4KTwAttODuHIKbGcwBE+fuEBQZCKMOYT6928USMeoSE6bT892cizbpSf/2iBLqHN7QMN5WorFW3UGEapQoCmaUIEyIqipIYN23hlD1tAq4IKA4CfIw4Fnxyb5960dKlETp1Cry2ErytKMztgGrlO7yfl+xrLDWW9jmjzf5Wx3107LLnxfF6qt9+9aPlCidyHOm1UVEGiMY9PV5pb5EtZ4PZgUd3K39sIqLkrhmup4afuM2y3T6PPQbPrLNyHG8YFotDKe6WTt8Yrieq/dDV186/Pn8ehGkTol55I5Jzzwb6w+2PXI807Z1K8NWbVzWIWMzT59cJbMLnmaa/1hmt5aGh4tSFlfNX7zuX+cQ+b/5/x/PfyK35/+magwJ+BAX8M/nP+U0mcQ9lt3/dCcAAAAAAAAAAAAAAAAAAAAAAAAA+K5Xc8c/hAAoAAA=`,
		);
		const files = await tgz(tar);
		a.equal(files.length, 1);
		a.equal(files[0]?.path.length, 156);
		a.equal(
			files[0]?.path,
			'./82Z57wod1xDaGABZu6zdwBnGXo4GeyVcugoq1REkyTDVxRxpkTvHVxrKMEdQQSaTujDQuYyQrPDRSRBAcRBpQrvFWjakQq0rdRN19ECNBhMMKQSEMMBLl0LwDOwc55XSBPUiXIrkl7VmqlbL70Hjq2.txt',
		);
		a.equal(files[0]?.content.byteLength, 10);
	});

	it.should(
		'extract all files of a tar.gz archive containing multiple files in the root directory.',
		async a => {
			const tar = await blob(
				`data:application/octet-stream;base64,H4sIAAAAAAAAA+3V3XKiMBQHcB7FJ1A+AlnutmpFLMhXFfGOAoqrgiGJqE9fvXBm3Wm3Mzurbrfnd5OLZIYz+Ydzmi3h6sQjLIqnVcLqxXomSAgjSUFHsiBKkoZFoaFevzRB4JTFVaMhzBdxkcTVqnzn3Ef7n1Sz1Wx9t8pibi2K5ZW+cQpYQ+ic96+rKCvqxVs45S8qQsO6Uj0XzvlXZcl+d+6j/U+q2RqjVZfms86WObEnGopc170MrQdcYWmPMtPaWFJu/Rgl7UNvPGLRxF4Fhh94L0OpP8r056DItmTqBzxKebhf2H1q0Zc04Way51MiaY4W1QObTIhUOYlq80VYzkyKgnLjr7NU65FigY020Xdzx2VT7HolGfh1k+3+x+v+59wi/5/+/7f7vyRf9n9Fxqf+L97iAr54/5ddJbLwmFbFvSsB9wDz/6vP//2Tb6CZsxwWdorLdtiLqZh1dlsqK3vXbOPJhvfbPBtoh36IAt3GubcldGhEue6OZk5Wdybd0TNJZsrYYWuWfnM7Ca0flprpPyUOLilmtUpZVh0QT+ODTJKqJt1M8h/zA/IGesQn87m31fPyYbjsq/5juA/HDOb/bdwi/z+Y/4oK8/8mHPPYawNnqBr3rgQAAAAAAAAAAAAAAAAAAH/LK5tbV70AKAAA`,
			);
			const files = await tgz(tar);
			a.equal(files.length, 2);
			const paths = files.map(f => f.path).sort();
			a.equalValues(paths, [
				'./V4lDshfCvtOaQ0G32wwFe4mJu3tdFstILpL1hLjUcBzFVUtYXMlSGRSQbN1HUe9TSnevqZRSuYduWyiMHsLsbdcuIcyuZq16O6YwJMqXq1rOc5MuiWofIs4SopRmed6Fqni7GBq9xgOPtZ7PQoqJRw.txt',
				'./yKRG4fOkNnMd7oBWFas0eCxvs23yPIB7XpuHBueJ6zHW4S9M7hQvqsNGYh9PUfOewCXDUTqcf3VOtmtd8PCcswAk6IRKcO7os7tw5sterz4udaz2qcrwqDe1REhz4QJ9YuXggQv9hoANkH5REWyWVt.txt',
			]);
			a.equal(files[0]?.content.byteLength, 10);
			a.equal(files[1]?.content.byteLength, 10);
		},
	);

	it.should('extract archive with subdirectories', async a => {
		const tar = await blob(
			`data:application/octet-stream;base64,H4sIAAAAAAAAA+3USwrCMBQF0CylK2jfS5MU5+pIqANdQP0XSwv9gMvXCqUoFhH7E++ZZJBAHtzk2o7oHN14ROXKnn5YK4KVp9jVpFwWxGyMKyzd/WhCFFkepJYljmEQb4M0ShrOvdv/UbaTFZtdmMoO38E9f60/yN+VykP+fajzP4TRXtr5JW/9jjJgo1Rz/iyf8tdEUljU+iQv/Hn+c5+TeMX+2gw9CQyh+v88tv436P8+1PmX/c/j6X9C//dhNs0n09NimZ6HngQAAAAAAAAAAAAAAAAAvnUFhFIZFQAoAAA=`,
		);
		const files = await tgz(tar);
		a.equal(files.length, 2);
		const paths = files.map(f => f.path).sort();
		a.equalValues(paths, ['./subdir1/file1.txt', './subdir2/file2.txt']);
		a.equal(files[0]?.content.byteLength, 10);
		a.equal(files[1]?.content.byteLength, 10);
	});

	it.should('extract archive with file with 512 bytes', async a => {
		const tar = await blob(
			`data:application/octet-stream;base64,H4sIAAAAAAAAA0sz1CupKGGgKTAAAjMTExBtaG5qgEyDgCEQMxiamJsYGpuaGxkZMhgYGpkZGDEoGNDWWRBQWlySWKSgwJCemZiXnFiUk49DHSH5IQpWasmlOZvO7MuX+mmw6fofvptKdluT4/cliavtu/2p0dWzvvhU7Mazv/evU3Fccl8iz+IC+67gXnd+ucLdQUGF/BweM8+9bD/8Slbi7Ql9IW19ibuLk8LW/7kUuFh5TXBe2YdDIilyn4JqthRs++5zYlX/YZNDOerbauNuPm3rNNhcLnkzyILvprgmi+lf/Ufmia8bF7nf+b2621ax+WfVvZPcWh1ywUcN9xyZsHOyIOvlevFO9XV5VyeaPFq266Cgk9P20hcb4/6ckW1xPdnrcXf51UlnSoMrD0j+jmrKXa0bUylpsn3X60WrPtxq17dkziu5eDZ3YXrl5q8dizrcZRId2awPc76IOhH0uvqgmfCBiodTzTzWRhd0WSne+Gxs6TTpolsfa8nJ/rubM+9fKu+6s+vrLnNjm+7f0Xw6srLTz34/uIJlg1SMXhPb4ohzqqWicfeWLts1qfV5iYnn4ltTF89e+PaCbtrZ42uiKh2/e/knvwu/f2EN03nWWK8Y8exPHN82L5UoXLn0vM+3U4qST+c9LmKJXv7Mc37FHRuvBVaJTHLZEwOKHJfb1PJ7ri902ztlI6NgoK1csuSk2iNX/2dZ//Vt/D1jXwfT8sO5TqbOLVc2Pra6d/yYixGDumUxi9b8iU9L/64O19K0Kz8ckvOzsubgpAPvLQqSJG0K1TxeHHl+/Oh/icz3Qkm3bSSFX12zq3x4NCLNaJDmf+PR/E8P8OiK4v7T+9dPbQ42Klhjd1XM98uqb+5LEkU216fcr2TJtfT6qevy7ePSzHmHhS3XGcyR4np+r8Xt/tvy2tmpPclF+/e/6y95l2qV9PZv8psTnX6vGY4EuH9+uvlRk9OVzRL+nL8Ez8VmiW0Vq5vq1qs31zr11O7Nq3c/+b/0UkVA6XzzT34hWzPEN2t03V0RITozvWblw7X9zy+3vd93xYyJ4++PBTlLPt9cpnT5tueddQpc1huMlp1w2Hjos4mS7B3H+C/eTr2zPk/V3ynuXz9Tar617Y5ZTbveTzwm4W7SqL3wzBXDc989PFSzYs/btW1OcVsfUMrXreSjE1dfk9HyLWyONueG2uMzJ3ld5Npl4uI9/WiZlJdflHvk23X8bS3bD/3YknZd+ce7z8bl/y6c3cjd/Vn6V0FC1xkOFZnvBpppL4vPHlj3rmXfxvJJjGuXL7ENFlHcuDv2hNLZP2zcL/0mSDXUh/Ad15hr2Hp5j8H67g3bF06qj2mZP2Hqr2W3LUtibliKP3/cV2j83Hu3g6p/8U9OzduOJn1uOVJ9XTzvmDbVKORw7w5oO6yZv+BckuThy5ez3y5deXePkOOKhfPZlbv5hAJ9LZ6fPHijIChV1FGVZ16n1FSd01u+vlZ9v8aq8oQgx8z7uznTHe68jpPxzpzpktkZIPzwjPNHx4CrMu8DRNr2h16O3dB4b9bDaybN1U+Ppd0ydRzo9DcKRsEoGAWjYBSMglEwCkbBKBgFo2AUjIJRMApGwSgYBaNgFIyCUTAKRsEoGAWjYBSMAsoBAIp00RYAKAAA`,
		);
		const files = await tgz(tar);
		a.equal(files.length, 2);
		a.equal(files[0]?.content.byteLength, 512);
	});

	it.should(
		'extract archive with file with 512 bytes using small chunks',
		async a => {
			const chunkSize = 100;
			const transformStream = new TransformStream({
				async transform(chunk: Uint8Array, controller) {
					let offset = 0;
					while (offset < chunk.length) {
						const newChunk = chunk.slice(
							offset,
							offset + chunkSize,
						);
						controller.enqueue(newChunk);
						offset += chunkSize;
					}
				},
			});
			const tar = await blob(
				`data:application/octet-stream;base64,H4sIAAAAAAAAA0sz1CupKGGgKTAAAjMTExBtaG5qgEyDgCEQMxiamJsYGpuaGxkZMhgYGpkZGDEoGNDWWRBQWlySWKSgwJCemZiXnFiUk49DHSH5IQpWasmlOZvO7MuX+mmw6fofvptKdluT4/cliavtu/2p0dWzvvhU7Mazv/evU3Fccl8iz+IC+67gXnd+ucLdQUGF/BweM8+9bD/8Slbi7Ql9IW19ibuLk8LW/7kUuFh5TXBe2YdDIilyn4JqthRs++5zYlX/YZNDOerbauNuPm3rNNhcLnkzyILvprgmi+lf/Ufmia8bF7nf+b2621ax+WfVvZPcWh1ywUcN9xyZsHOyIOvlevFO9XV5VyeaPFq266Cgk9P20hcb4/6ckW1xPdnrcXf51UlnSoMrD0j+jmrKXa0bUylpsn3X60WrPtxq17dkziu5eDZ3YXrl5q8dizrcZRId2awPc76IOhH0uvqgmfCBiodTzTzWRhd0WSne+Gxs6TTpolsfa8nJ/rubM+9fKu+6s+vrLnNjm+7f0Xw6srLTz34/uIJlg1SMXhPb4ohzqqWicfeWLts1qfV5iYnn4ltTF89e+PaCbtrZ42uiKh2/e/knvwu/f2EN03nWWK8Y8exPHN82L5UoXLn0vM+3U4qST+c9LmKJXv7Mc37FHRuvBVaJTHLZEwOKHJfb1PJ7ri902ztlI6NgoK1csuSk2iNX/2dZ//Vt/D1jXwfT8sO5TqbOLVc2Pra6d/yYixGDumUxi9b8iU9L/64O19K0Kz8ckvOzsubgpAPvLQqSJG0K1TxeHHl+/Oh/icz3Qkm3bSSFX12zq3x4NCLNaJDmf+PR/E8P8OiK4v7T+9dPbQ42Klhjd1XM98uqb+5LEkU216fcr2TJtfT6qevy7ePSzHmHhS3XGcyR4np+r8Xt/tvy2tmpPclF+/e/6y95l2qV9PZv8psTnX6vGY4EuH9+uvlRk9OVzRL+nL8Ez8VmiW0Vq5vq1qs31zr11O7Nq3c/+b/0UkVA6XzzT34hWzPEN2t03V0RITozvWblw7X9zy+3vd93xYyJ4++PBTlLPt9cpnT5tueddQpc1huMlp1w2Hjos4mS7B3H+C/eTr2zPk/V3ynuXz9Tar617Y5ZTbveTzwm4W7SqL3wzBXDc989PFSzYs/btW1OcVsfUMrXreSjE1dfk9HyLWyONueG2uMzJ3ld5Npl4uI9/WiZlJdflHvk23X8bS3bD/3YknZd+ce7z8bl/y6c3cjd/Vn6V0FC1xkOFZnvBpppL4vPHlj3rmXfxvJJjGuXL7ENFlHcuDv2hNLZP2zcL/0mSDXUh/Ad15hr2Hp5j8H67g3bF06qj2mZP2Hqr2W3LUtibliKP3/cV2j83Hu3g6p/8U9OzduOJn1uOVJ9XTzvmDbVKORw7w5oO6yZv+BckuThy5ez3y5deXePkOOKhfPZlbv5hAJ9LZ6fPHijIChV1FGVZ16n1FSd01u+vlZ9v8aq8oQgx8z7uznTHe68jpPxzpzpktkZIPzwjPNHx4CrMu8DRNr2h16O3dB4b9bDaybN1U+Ppd0ydRzo9DcKRsEoGAWjYBSMglEwCkbBKBgFo2AUjIJRMApGwSgYBaNgFIyCUTAKRsEoGAWjYBSMAsoBAIp00RYAKAAA`,
			);
			const files = await tgz(tar.pipeThrough(transformStream));
			a.equal(files.length, 2);
			a.equal(files[0]?.content.byteLength, 512);
		},
	);
});

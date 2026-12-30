interface Header {
	path: string;
	lastModified: Date;
}

export interface Options {
	hardLinks?: boolean;
}

export interface Output extends Header {
	content: Uint8Array;
}

function headerType(buffer: Uint8Array) {
	const type = string(buffer, 156, 1);
	if (type === 'S') throw new Error('Unsupported GNU sparse file');
	return type === 'X' ? 'x' : type;
}

function isRegular(type: string) {
	return type === '0' || type === '' || type === '7';
}

function isMetadata(type: string) {
	return type === 'L' || type === 'K' || type === 'x' || type === 'g';
}

function hasValidHeader(buffer: Uint8Array) {
	let sum = 8 * 32;
	for (let i = 0; i < 148; i++) sum += buffer[i] ?? 0;
	for (let i = 156; i < 512; i++) sum += buffer[i] ?? 0;
	if (sum === 8 * 32 && !buffer.subarray(148, 156).some(Boolean)) return false;

	let i = 148;
	while (i < 156 && buffer[i] === 32) i++;
	let stored = 0;
	while (i < 156) {
		const digit = (buffer[i] ?? 0) - 48;
		if (digit < 0 || digit > 7) break;
		stored = stored * 8 + digit;
		i++;
	}
	while (i < 156 && (buffer[i] === 32 || buffer[i] === 0)) i++;
	if (i !== 156 || stored !== sum)
		throw new Error('Invalid tar header checksum');
	return true;
}

function pad512(n: number) {
	const r = n % 512;
	return n + (r && 512 - r);
}

function copy(data: Uint8Array) {
	const result = new Uint8Array(data.length);
	result.set(data);
	return result;
}

const decoder = new TextDecoder();
const pathDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
const strictPathDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });

function decodePath(bytes: Uint8Array) {
	try {
		return strictPathDecoder.decode(bytes);
	} catch {
		throw new Error('Invalid UTF-8 filename');
	}
}

function field(buffer: Uint8Array, start: number, size: number) {
	const len = start + size;
	let i = start;
	while (i < len && buffer[i] !== 0) i++;
	return buffer.subarray(start, i);
}

function string(buffer: Uint8Array, start: number, size: number) {
	return decoder.decode(field(buffer, start, size));
}

function paxTime(value: string) {
	const match = /^([+-]?\d+)(?:\.(\d+))?$/.exec(value);
	if (!match) return;
	const millis = (match[2] ?? '').slice(0, 3).padEnd(3, '0');
	const date = new Date(Number(match[1] + millis));
	if (Number.isFinite(date.getTime())) return date;
}

function parsePax(data: Uint8Array, hardLinks: boolean, global?: { mtime?: Date }) {
	let path: Uint8Array | undefined;
	let linkPath: Uint8Array | undefined;
	let size: number | undefined;
	let lastModified: Date | undefined;
	let start = 0;
	while (start < data.length) {
		const space = data.indexOf(32, start);
		if (space < 0) throw new Error('Invalid PAX record');
		const length = decoder.decode(data.subarray(start, space));
		const end = start + Number(length);
		if (
			!/^\d+$/.test(length) ||
			end <= space + 3 ||
			end > data.length ||
			data[end - 1] !== 10
		)
			throw new Error('Invalid PAX record');
		const record = decoder.decode(data.subarray(space + 1, end - 1));
		if (record.indexOf('=') < 1) throw new Error('Invalid PAX record');
		if (global) {
			if (record === 'mtime=') global.mtime = undefined;
			else if (record.startsWith('mtime='))
				global.mtime = paxTime(record.slice(6)) ?? global.mtime;
		} else if (record.startsWith('GNU.sparse.')) {
			throw new Error('Unsupported GNU PAX sparse file');
		} else if (record.startsWith('path='))
			path = copy(data.subarray(data.indexOf(61, space + 1) + 1, end - 1));
		else if (hardLinks && record.startsWith('linkpath='))
			linkPath = copy(data.subarray(data.indexOf(61, space + 1) + 1, end - 1));
		else if (record === 'mtime=') lastModified = new Date(NaN);
		else if (record.startsWith('mtime=')) lastModified = paxTime(record.slice(6));
		else if (record.startsWith('size=')) {
			const value = record.slice(5);
			size = Number(value);
			if (!/^\d+$/.test(value) || !Number.isSafeInteger(size))
				throw new Error('Invalid PAX record');
		}
		start = end;
	}
	return { path, linkPath, size, lastModified };
}

/* 
   The `untar` function takes a buffer (Uint8Array) and processes it as a tar archive.
   It creates a new `ReadableStream` that wraps the buffer and immediately enqueues 
   and closes it. This stream is then passed into the `untarStream` function for 
   extracting the tar file contents.
*/
export function untar(buffer: Uint8Array, options?: Options) {
	return untarStream(
		new ReadableStream({
			pull(controller) {
				controller.enqueue(buffer);
				controller.close();
			},
		}),
		options,
	);
}

/* 
   The `untarStream` function processes a `ReadableStream` containing a tar archive, 
   parsing its headers and extracting files. 
   This function maintains minimal memory usage by iterating over the stream and avoids loading the full archive into memory. 
   It's robust enough to handle edge cases like fragmented tar data and flexible filenames.
*/
export async function untarStream(stream: ReadableStream<Uint8Array>, options?: Options) {
	const result: Output[] = [];
	const targets = options?.hardLinks ? new Map<string, Uint8Array>() : undefined;
	let linkPath: Uint8Array | undefined;
	let header: Header | 'D' | 'L' | 'K' | 'x' | 'g' | undefined;
	let expected = 512;
	let size = 0;
	const fragments: Uint8Array[] = [];
	let pending = 0;
	let tailUsed = 0;
	let longName: Uint8Array | undefined;
	let paxSize: number | undefined;
	let paxModified: Date | undefined;
	const globalPax: { mtime?: Date } = {};
	let needsMember = false;
	let zeroBlocks = 0;

	function emit(member: Header, content: Uint8Array) {
		result.push({ ...member, content });
		targets?.set(member.path, content);
	}

	function checkEnd() {
		if (needsMember) throw new Error('Truncated tar header');
	}

	function entrySize(buffer: Uint8Array, regular: boolean) {
		if (regular && paxSize !== undefined) return paxSize;
		if (buffer[124] === 0x80) {
			let length = 0;
			for (const byte of buffer.subarray(125, 136)) length = length * 256 + byte;
			if (!Number.isSafeInteger(length) || !Number.isSafeInteger(pad512(length)))
				throw new Error('Invalid entry content size');
			return length;
		}
		const field = String.fromCharCode(...buffer.subarray(124, 136));
		if (!/^ *[0-7]+[ \0]*$/.test(field))
			throw new Error('Invalid entry content size');
		return parseInt(field, 8);
	}

	function headerTime(buffer: Uint8Array) {
		const marker = buffer[136];
		if (marker !== 0x80 && marker !== 0xff)
			return parseInt(string(buffer, 136, 12), 8) * 1000;

		let seconds = marker === 0xff ? -1 : 0;
		for (const byte of buffer.subarray(137, 148)) seconds = seconds * 256 + byte;
		return seconds * 1000;
	}

	function entryTime(buffer: Uint8Array) {
		return paxModified ?? new Date(globalPax.mtime ?? headerTime(buffer));
	}

	function hasPrefix(buffer: Uint8Array) {
		return buffer[345] && string(buffer, 257, 6) === 'ustar' &&
			string(buffer, 263, 2) === '00';
	}

	function entryPath(buffer: Uint8Array, regular: boolean, override?: Uint8Array) {
		const name = override ?? field(buffer, 0, 100);
		let path = regular ? decodePath(name) : pathDecoder.decode(name);
		if (!override && regular && hasPrefix(buffer)) {
			path = decodePath(field(buffer, 345, 155)) + '/' + path;
		}
		if (/(^|[\\/])\.\.([\\/]|$)/.test(path))
			throw new Error(`Invalid path: ${path}`);
		return path;
	}

	function readHeader(buffer: Uint8Array) {
		const type = headerType(buffer);
		if (type === 'V') return;
		const regular = isRegular(type);
		size = entrySize(buffer, regular);
		const hardLink = targets && type === '1' && size === 0;
		const metadata = isMetadata(type);
		const path = entryPath(buffer, regular || !!hardLink,
			longName?.length && !(metadata && targets) ? longName : undefined);
		const lastModified = entryTime(buffer);

		if (metadata) {
			header = type;
			if (type !== 'g') needsMember = true;
			if (!targets) longName = undefined;
		} else {
			needsMember = false;
			paxSize = undefined;
			paxModified = undefined;
			if (regular) header = { path, lastModified };
			else if (hardLink) {
				const target = decodePath(linkPath ?? field(buffer, 157, 100));
				const content = targets.get(target);
				if (!content) throw new Error(`Missing hard link target: ${target}`);
				emit({ path, lastModified }, content);
			} else if (type === 'D') header = type;
			longName = linkPath = undefined;
		}
		if (header) expected = pad512(size);
	}

	function consume(buffer: Uint8Array, assembled?: Uint8Array) {
		while (buffer.length >= expected) {
			if (header) {
				if (header === 'L') longName = copy(field(buffer, 0, size));
				else if (header === 'K' && targets) linkPath = copy(field(buffer, 0, size));
				else if (header === 'g') parsePax(buffer.subarray(0, size), false, globalPax);
				else if (header === 'x') {
					const pax = parsePax(buffer.subarray(0, size), !!targets);
					longName = pax.path ?? longName;
					linkPath = pax.linkPath ?? linkPath;
					paxSize = pax.size;
					paxModified = pax.lastModified;
				} else if (typeof header === 'object')
					emit(header, assembled ?? copy(buffer.subarray(0, size)));
				buffer = buffer.subarray(expected);
				header = undefined;
				expected = 512;
				continue;
			}
			if (!hasValidHeader(buffer)) {
				checkEnd();
				if (++zeroBlocks === 2) return buffer.subarray(buffer.length);
				buffer = buffer.subarray(512);
				continue;
			}
			zeroBlocks = 0;
			if (buffer[0]) readHeader(buffer);
			buffer = buffer.subarray(512);
		}
		return buffer;
	}

	function save(fragment: Uint8Array) {
		if (!fragment.length) return;
		if (header === 'D') {
			expected -= fragment.length;
			return;
		}
		const tail = fragments[fragments.length - 1];
		if (tail && tailUsed < tail.length) {
			const count = Math.min(fragment.length, tail.length - tailUsed);
			tail.set(count === fragment.length ? fragment : fragment.subarray(0, count), tailUsed);
			tailUsed += count;
			pending += count;
			if (count === fragment.length) return;
			fragment = fragment.subarray(count);
		}
		const capacity = Math.min(expected - pending, Math.max(16384, fragment.length));
		const block = new Uint8Array(capacity);
		block.set(fragment);
		fragments.push(block);
		tailUsed = fragment.length;
		pending += tailUsed;
	}

	const reader = stream.getReader();
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			let buffer = value;
			if (pending) {
				const needed = expected - pending;
				if (buffer.length < needed) {
					save(buffer);
					continue;
				}
				const joined = new Uint8Array(expected);
				let offset = 0;
				for (const fragment of fragments) {
					const remaining = pending - offset;
					const part = fragment.length > remaining
						? fragment.subarray(0, remaining)
						: fragment;
					joined.set(part, offset);
					offset += part.length;
				}
				joined.set(buffer.subarray(0, needed), pending);
				fragments.length = pending = tailUsed = 0;
				consume(joined, header && size === expected ? joined : undefined);
				buffer = buffer.subarray(needed);
			}
			if (zeroBlocks < 2) save(consume(buffer));
		}
	} catch (error) {
		void reader.cancel(error).catch(() => undefined);
		throw error;
	} finally {
		reader.releaseLock();
	}
	if (header === 'D') throw new Error('Truncated GNU directory');
	if (header === 'L') throw new Error('Truncated GNU long name');
	if (header === 'K') throw new Error('Truncated GNU long link');
	if (header === 'x' || header === 'g') throw new Error('Truncated PAX header');
	if (header) throw new Error('Truncated file');
	checkEnd();
	if (fragments.some(part => part.some(byte => byte !== 0)))
		throw new Error('Truncated tar header');
	return result;
}

/* 
   The `tgz` function takes a `ReadableStream` of gzipped tar data as input,
   decompresses it,
   and then passes the resulting uncompressed stream into the `untarStream` function 
   for parsing and extracting its contents. 
*/
export default async function tgz(stream: ReadableStream<Uint8Array>, options?: Options) {
	const ds = new DecompressionStream('gzip');
	const decompressedStream = stream.pipeThrough(ds);
	return untarStream(decompressedStream, options);
}

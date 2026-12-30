import { rejects } from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { finished } from 'node:stream/promises';
import { mock } from 'node:test';
import { promisify } from 'node:util';
import { spec } from '@cxl/spec';
import {
	DefaultParameters,
	formatHelp,
	getErrorCode,
	mkdirp,
	parseArgv,
	parseArgvHelp,
	parseJson,
	parseParameters,
	readJson,
	sh,
} from './index.js';

function captureOutput(
	write: (stdout: PassThrough, stderr: PassThrough) => void,
	code: number | null = 0,
	signal: NodeJS.Signals | null = null,
) {
	class Child extends EventEmitter {
		stdout = new PassThrough();
		stderr = new PassThrough();
	}
	const child = new Child();
	const { stdout, stderr } = child;
	const spawn = mock.method(childProcess, 'spawn', () => child);
	let result: Promise<string>;
	try {
		syncBuiltinESMExports();
		result = sh('test');
	} finally {
		spawn.mock.restore();
		syncBuiltinESMExports();
	}
	write(stdout, stderr);
	stdout.end();
	stderr.end();
	return Promise.all([finished(stdout), finished(stderr)]).then(() => {
		child.emit('close', code, signal);
		return result;
	});
}

function maskedInput(
	chunks: (string | number[])[],
	interrupt?: 'end' | 'close' | 'error',
	raw = false,
	encoding: BufferEncoding | null = null,
	buffered: number[] = [],
) {
	const url = new URL('./index.js', import.meta.url).href;
	const script = `
		import { PassThrough } from 'node:stream';
		import { input } from ${JSON.stringify(url)};
		const stdin = Object.assign(new PassThrough(), {
			isTTY: true,
			isRaw: ${raw},
			setRawMode(enabled) { this.isRaw = enabled; },
		});
		Object.defineProperty(process, 'stdin', { value: stdin });
		const encoding = ${JSON.stringify(encoding)};
		if (encoding) stdin.setEncoding(encoding);
		const buffered = Buffer.from(${JSON.stringify(buffered)});
		if (buffered.length) stdin.write(buffered);
		const result = input({ prompt: 'Password: ', mask: true });
		for (const chunk of ${JSON.stringify(chunks)}) stdin.write(Buffer.from(chunk));
		const interrupt = ${JSON.stringify(interrupt)};
		const failure = new Error('Stream failure');
		const timer = setTimeout(() => process.exit(1), 1000);
		if (interrupt === 'end') stdin.end();
		if (interrupt === 'close') stdin.destroy();
		if (interrupt === 'error') stdin.destroy(failure);
		const outcome = await result.then(
			value => ({ value }),
			error => ({ error: error === failure ? 'original' : error.message }),
		);
		clearTimeout(timer);
		console.log(JSON.stringify({
			...outcome,
			encoding: stdin.readableEncoding,
			raw: stdin.isRaw,
			paused: stdin.isPaused(),
			listeners: ['data', 'end', 'close', 'error'].reduce(
				(sum, event) => sum + stdin.listenerCount(event), 0,
			),
		}));
		if (!interrupt && !encoding) {
			const next = new Promise(resolve => stdin.once('data', resolve));
			stdin.resume();
			stdin.write(Buffer.from('ff41', 'hex'));
			const chunk = await next;
			if (!Buffer.isBuffer(chunk) || chunk.toString('hex') !== 'ff41')
				throw new Error('Expected unmodified stdin bytes');
		}
	`;
	return new Promise<{ status: number | string; stdout: string; stderr: string }>((resolve, reject) => {
		childProcess.execFile(
			process.execPath,
			['--input-type=module', '-e', script],
			{ timeout: 5000 },
			(error, stdout, stderr) => {
				if (error && typeof error.code !== 'number') return reject(error);
				resolve({ status: error?.code ?? 0, stdout, stderr });
			},
		);
	});
}

export default spec('program', s => {
	for (const [data, answers, tty] of [
		['Alice', ['Alice']],
		['Alice', ['Alice'], true],
		['', [null]],
		['\n', ['']],
		['Alice\n', ['Alice']],
		['Alice\nBob\n', ['Alice']],
		['Alice\nBob\n', ['Alice', 'Bob']],
		['Alice\r\n\r\nBob', ['Alice', '', 'Bob', null]],
	] as const) {
		s.test(`input reads piped ${JSON.stringify(data)} (${answers.length})${tty ? ' to TTY' : ''}`, async a => {
			const url = new URL('./index.js', import.meta.url).href;
			const script = `
				import assert from 'node:assert/strict';
				import { input } from ${JSON.stringify(url)};
				if (${!!tty}) process.stdout.isTTY = true;
				const listeners = () => ['data', 'end', 'error', 'close'].map(
					event => process.stdin.listeners(event)
				);
				const before = listeners();
				for (let i = 0; i < ${answers.length}; i++) {
					const result = await input({ prompt: 'Name: ' }).then(
						value => ({ value }),
						error => ({ error: error.message })
					);
					assert.deepEqual(listeners(), before);
					console.log(JSON.stringify(result));
				}
			`;
			const run = promisify(childProcess.execFile)(
				process.execPath,
				['--input-type=module', '-e', script],
				{ timeout: 3000 },
			);
			if (data.endsWith('\n')) run.child.stdin?.write(data);
			else run.child.stdin?.end(data);
			const { stdout, stderr } = await run;
			a.equal(stderr, '');
			const expected = answers.map(value => {
				const result = value === null ? { error: 'End of input' } : { value };
				return `Name: ${JSON.stringify(result)}\n`;
			});
			a.equal(stdout, expected.join(''));
		});
	}

	for (const [mode, raw = false, keepOpen = false] of [
		['empty'],
		['partial'],
		['closed'],
		['line'],
		['error'],
		['redirected'],
		['retry'],
		['line', false, true],
		['line', true, true],
		['error', false, true],
		['error', true, true],
	] as const) {
		const suffix = keepOpen ? ` (open, raw=${raw})` : '';
		s.test('unmasked TTY input: ' + mode + suffix, async a => {
			const url = new URL('./index.js', import.meta.url).href;
			const script = `
				import assert from 'node:assert/strict';
				import { once } from 'node:events';
				import { PassThrough } from 'node:stream';
				import { input } from ${JSON.stringify(url)};
				const mode = ${JSON.stringify(mode)};
				const stdin = Object.assign(new PassThrough(), {
					isTTY: true,
					isRaw: ${raw},
					setRawMode(enabled) { this.isRaw = enabled; },
				});
				Object.defineProperty(process, 'stdin', { value: stdin });
				process.stdout.isTTY = mode !== 'redirected';
				if (mode === 'closed') {
					const closed = once(stdin, 'close');
					stdin.destroy();
					await closed;
				}
				const failure = new Error('stream failure');
				const timer = setTimeout(() => assert.fail('input did not settle'), 1000);
				if (mode === 'retry') {
					const first = input({ prompt: 'Name: ' });
					stdin.write('Bob\\n');
					assert.equal(await first, 'Bob');
				}
				const result = input({ prompt: 'Name: ' });
				if (mode === 'line') stdin.write('Alice\\n');
				if (mode === 'partial' || mode === 'redirected') stdin.write('partial');
				if (!${keepOpen}) stdin.destroy(mode === 'error' ? failure : undefined);
				else if (mode === 'error') stdin.emit('error', failure);
				if (mode === 'line') assert.equal(await result, 'Alice');
				else if (mode === 'error') await assert.rejects(result, e => e === failure);
				else await assert.rejects(result, { message: 'End of input' });
				clearTimeout(timer);
				assert.equal(stdin.isRaw, ${raw});
				for (const event of ['data', 'close', 'error'])
					assert.equal(stdin.listenerCount(event), 0, event);
			`;
			const { stderr } = await promisify(childProcess.execFile)(
				process.execPath,
				['--input-type=module', '-e', script],
				{ timeout: 3000 },
			);
			a.equal(stderr, '');
		});
	}

	[true, false].forEach(terminal => {
		s.test('encoded unmasked TTY input, terminal=' + terminal, async a => {
			const url = new URL('./index.js', import.meta.url).href;
			const script = `
				import assert from 'node:assert/strict';
				import { PassThrough } from 'node:stream';
				import { input } from ${JSON.stringify(url)};
				process.stdout.isTTY = ${terminal};
				const timer = setTimeout(() => assert.fail('input did not settle'), 1500);
				for (const encoding of [null, 'utf8', 'latin1', 'hex', 'base64', 'base64url', 'ascii', 'utf16le']) {
					const raw = !${terminal};
					const stdin = Object.assign(new PassThrough(), {
						isTTY: true,
						isRaw: raw,
						setRawMode(enabled) { this.isRaw = enabled; },
					});
					Object.defineProperty(process, 'stdin', { value: stdin, configurable: true });
					if (encoding) stdin.setEncoding(encoding);
					const counts = () => ['data', 'end', 'close', 'error'].map(e => stdin.listenerCount(e));
					const baseline = counts();
					const check = () => {
						assert.equal(stdin.readableEncoding, encoding);
						assert.equal(stdin.isRaw, raw);
						assert.ok(stdin.isPaused());
						assert.deepEqual(counts(), baseline);
					};
					const ask = () => input({ prompt: '' });
					const line = Buffer.from('café\\r');
					const buffered = encoding === 'base64' ? 2 : 0;
					if (buffered) stdin.write(line.subarray(0, buffered));
					const first = ask();
					const second = ask();
					stdin.write(line.subarray(buffered, 4));
					stdin.write(line.subarray(4));
					assert.equal(await first, 'café', encoding);
					stdin.write('next\\r');
					assert.equal(await second, 'next');
					check();
					const failed = ask();
					const error = new Error('stream failure');
					stdin.emit('error', error);
					await assert.rejects(failed, e => e === error);
					check();
					const retry = ask();
					stdin.write('ok\\r');
					assert.equal(await retry, 'ok');
					check();
					const closed = ask();
					stdin.destroy();
					await assert.rejects(closed, { message: 'End of input' });
					check();
				}
				clearTimeout(timer);
			`;
			const { stderr } = await promisify(childProcess.execFile)(
				process.execPath,
				['--input-type=module', '-e', script],
				{ timeout: 3000 },
			);
			a.equal(stderr, '');
		});
	});

	for (const [firstMask, secondMask, mode, encoding] of [
		[true, false, 'lines'],
		[false, true, 'lines'],
		[false, true, 'pasteCR'],
		[false, true, 'pasteLF'],
		[false, true, 'pasteCRLF'],
		[true, true, 'lines'],
		[true, true, 'lines', 'base64'],
		[true, true, 'retry', 'utf16le'],
		[false, false, 'lines'],
		[false, true, 'end'],
		[true, false, 'close'],
		[false, true, 'error'],
		[true, false, 'retry'],
		[true, false, 'handoff'],
		[false, true, 'handoff'],
		[true, false, 'reentrant'],
		[false, true, 'setup'],
		[false, false, 'raw'],
		[true, false, 'raw'],
		[true, false, 'failfast'],
	] as const) {
		s.test(`overlapping TTY input: ${firstMask}/${secondMask} ${[mode, encoding].filter(Boolean).join(' ')}`, async a => {
			const url = new URL('./index.js', import.meta.url).href;
			const script = `
				import assert from 'node:assert/strict';
				import { PassThrough } from 'node:stream';
				import { setImmediate } from 'node:timers/promises';
				import { input } from ${JSON.stringify(url)};
				const mode = '${mode}';
				const stdin = Object.assign(new PassThrough(), {
					isTTY: true,
					isRaw: ${secondMask},
					setRawMode(enabled) {
						if (mode === 'raw' && enabled) this.emit('error', failure);
						else this.isRaw = enabled;
					},
				});
				Object.defineProperty(process, 'stdin', { value: stdin });
				process.stdout.isTTY = true;
				let output = '';
				const failure = new Error('stream failure');
				let second;
				const encoding = ${JSON.stringify(encoding ?? null)};
				if (encoding) stdin.setEncoding(encoding);
				const next = () => input({ prompt: 'Two:', mask: ${secondMask} });
				process.stdout.write = chunk => {
					output += chunk;
					if (mode === 'setup' && chunk === 'One:') stdin.emit('error', failure);
					if (mode === 'reentrant' && chunk === 'One:') second = next();
					return true;
				};
				const counts = () => ['data', 'end', 'close', 'error'].map(
					event => stdin.listenerCount(event)
				);
				const baseline = counts();
				const first = input({ prompt: 'One:', mask: ${firstMask} });
				second ??= next();
				const calls = [first, second];
				if (mode === 'failfast') calls.push(next());
				const both = Promise.allSettled(calls);
				assert.equal(output, 'One:');
				const separator = { pasteCR: '\\r', pasteLF: '\\n', pasteCRLF: '\\r\\n' }[mode];
				if (mode === 'lines' || mode === 'reentrant' || separator) {
					let settled = false;
					second.then(() => settled = true);
					stdin.write(separator ? 'alpha' + separator + 'SAMPLE\\r' : 'alpha\\r');
					assert.equal(await first, 'alpha');
					await setImmediate();
					assert.equal(settled, false);
					assert.equal(output, 'One:' + (${firstMask} ? '\\n' : 'alpha\\r\\n') + 'Two:');
					stdin.write('beta\\r');
					assert.equal(await second, 'beta');
					assert.equal(output, 'One:' + (${firstMask} ? '\\n' : 'alpha\\r\\n')
						+ 'Two:' + (${secondMask} ? '\\n' : 'beta\\r\\n'));
				} else {
					if (mode === 'failfast') {
						const failed = Promise.all(calls);
						stdin.emit('error', failure);
						assert.equal(await failed.catch(e => e), failure);
						const retry = input({ prompt: 'Retry:' });
						stdin.write('ok\\r');
						assert.equal(await retry, 'ok');
					}
					if (mode === 'end') stdin.end();
					if (mode === 'close') stdin.destroy();
					if (mode === 'error') stdin.destroy(failure);
					if (mode === 'handoff') stdin.write('alpha\\r');
					if (mode === 'retry' || mode === 'handoff') stdin.emit('error', failure);
					const results = await both;
					if (mode === 'handoff') {
						assert.deepEqual(results.shift(), { status: 'fulfilled', value: 'alpha' });
						assert.equal(output, 'One:' + (${firstMask} ? '\\n' : 'alpha\\r\\n'));
					} else if (mode !== 'failfast') assert.equal(output, 'One:');
					for (const result of results) {
						assert.equal(result.status, 'rejected');
						if (mode === 'end' || mode === 'close')
							assert.equal(result.reason.message, 'End of input');
						else assert.equal(result.reason, failure);
					}
					if (mode === 'retry' || mode === 'handoff') {
						assert.equal(stdin.readableEncoding, encoding);
						const retry = input({ prompt: 'Retry:', mask: !!encoding });
						stdin.write('ok\\r');
						assert.equal(await retry, 'ok');
					}
				}
				assert.equal(stdin.readableEncoding, encoding);
				assert.equal(stdin.isRaw, ${secondMask});
				assert.ok(stdin.isPaused());
				assert.deepEqual(counts(), baseline);
			`;
			const { stderr } = await promisify(childProcess.execFile)(
				process.execPath,
				['--input-type=module', '-e', script],
				{ timeout: 3000 },
			);
			a.equal(stderr, '');
		});
	}

	for (const mode of ['pipe', 'tty', 'masked']) {
		for (const schedule of ['microtask', 'immediate']) {
			s.test(`input error after answer: ${mode} (${schedule})`, async a => {
				const url = new URL('./index.js', import.meta.url).href;
				const script = `
					import assert from 'node:assert/strict';
					import { PassThrough } from 'node:stream';
					import { input } from ${JSON.stringify(url)};
					const stdin = Object.assign(new PassThrough(), {
						isTTY: ${mode !== 'pipe'},
						isRaw: false,
						setRawMode(enabled) { this.isRaw = enabled; },
					});
					Object.defineProperty(process, 'stdin', { value: stdin });
					process.stdout.isTTY = true;
					const counts = () => ['data', 'end', 'error', 'close'].map(
						event => stdin.listenerCount(event)
					);
					const before = counts();
					const ask = () => input({ prompt: '', mask: ${mode === 'masked'} });
					const failure = new Error('stream failure');
					async function run() {
						const result = ask();
						stdin.write('Alice\\nBob\\npartial');
						stdin.destroy(failure);
						assert.equal(await result, 'Alice');
						if (!stdin.isTTY) {
							assert.equal(await ask(), 'Bob');
							await assert.rejects(ask(), e => e === failure);
						}
						await new Promise(resolve => setImmediate(resolve));
						assert.deepEqual(counts(), before);
						assert.equal(stdin.isRaw, false);
						assert.ok(stdin.isPaused());
					}
					if (${schedule === 'immediate'}) {
						await new Promise((resolve, reject) =>
							setImmediate(() => run().then(resolve, reject))
						);
					} else await run();
				`;
				const { stderr } = await promisify(childProcess.execFile)(
					process.execPath,
					['--input-type=module', '-e', script],
					{ timeout: 3000 },
				);
				a.equal(stderr, '');
			});
		}
	}

	for (const mode of ['empty', 'partial', 'closed', 'buffered', 'error', 'end']) {
		s.test('piped input interruption: ' + mode, async a => {
			const url = new URL('./index.js', import.meta.url).href;
			const script = `
				import assert from 'node:assert/strict';
				import { once } from 'node:events';
				import { PassThrough } from 'node:stream';
				import { input } from ${JSON.stringify(url)};
				const mode = ${JSON.stringify(mode)};
				const stdin = new PassThrough();
				Object.defineProperty(process, 'stdin', { value: stdin });
				const counts = () => ['data', 'end', 'error', 'close'].map(
					event => stdin.listenerCount(event)
				);
				const before = counts();
				const ask = () => input({ prompt: 'Name: ' });
				const failure = new Error('stream failure');
				if (mode === 'closed') {
					const closed = once(stdin, 'close');
					stdin.destroy();
					await closed;
				}
				const timer = setTimeout(() => assert.fail('input did not settle'), 1000);
				let result = ask();
				if (mode === 'buffered') stdin.write('Alice\\nBob\\npartial');
				if (mode === 'partial') stdin.write('partial');
				if (mode === 'end') stdin.end('partial');
				else stdin.destroy(mode === 'error' ? failure : undefined);
				if (mode === 'buffered') {
					assert.equal(await result, 'Alice');
					assert.equal(await ask(), 'Bob');
					result = ask();
				}
				if (mode === 'end') assert.equal(await result, 'partial');
				else if (mode === 'error') await assert.rejects(result, e => e === failure);
				else await assert.rejects(result, /Input closed/);
				clearTimeout(timer);
				assert.deepEqual(counts(), before);
				assert.ok(stdin.isPaused());
			`;
			const { stdout, stderr } = await promisify(childProcess.execFile)(
				process.execPath,
				['--input-type=module', '-e', script],
				{ timeout: 3000 },
			);
			a.equal(stderr, '');
			a.equal(stdout, 'Name: '.repeat(mode === 'buffered' ? 3 : 1));
		});
	}

	for (const mode of ['batch', 'later', 'eof', 'short', 'error', 'close', 'sync', 'microtask', 'answered', 'encoded', 'paused', 'prebuffered']) {
		s.test('overlapping piped input: ' + mode, async a => {
			const url = new URL('./index.js', import.meta.url).href;
			const handoff = ['sync', 'microtask', 'answered', 'encoded', 'paused', 'prebuffered'].includes(mode);
			const count = ['batch', 'later', 'eof', 'answered', 'encoded'].includes(mode) ? 2 : handoff ? 4 : 3;
			const script = `
				import assert from 'node:assert/strict';
				import { PassThrough } from 'node:stream';
				import { setImmediate } from 'node:timers/promises';
				import { input } from ${JSON.stringify(url)};
				const mode = ${JSON.stringify(mode)};
				const stdin = new PassThrough();
				if (mode === 'encoded') stdin.setEncoding('utf8');
				Object.defineProperty(process, 'stdin', { value: stdin });
				const counts = () => ['data', 'end', 'error', 'close'].map(
					event => stdin.listenerCount(event)
				);
				const before = counts();
				const timer = setTimeout(() => assert.fail('input did not settle'), 1000);
				if (mode === 'prebuffered') stdin.write('alpha\\npartial');
				const pending = Array.from({ length: ${count} }, (_, i) =>
					input({ prompt: String(i) }).catch(error => error)
				);
				const failure = new Error('stream failure');
				if (mode === 'batch') stdin.write('alpha\\nbeta\\n');
				else if (mode === 'short') stdin.end('alpha\\nbeta\\n');
				else if (mode === 'prebuffered') stdin.emit('error', failure);
				else if (mode === 'paused') {
					stdin.write('alpha\\n');
					queueMicrotask(() => {
						assert.ok(stdin.isPaused());
						stdin.write('beta\\npartial');
						stdin.emit('error', failure);
					});
				} else if (${handoff}) {
					stdin.write(mode === 'answered' ? 'alpha\\nbeta\\rpartial' : 'alpha\\nbeta\\npartial');
					stdin.write(Buffer.from([0xe2]));
					const fail = () => stdin.emit('error', failure);
					if (mode === 'sync') fail();
					else queueMicrotask(fail);
				} else if (mode === 'error' || mode === 'close') {
					stdin.write('alpha\\npartial');
					stdin.destroy(mode === 'error' ? failure : undefined);
				} else {
					stdin.write('alpha\\n');
					assert.equal(await pending[0], 'alpha');
					assert.equal(await Promise.race([pending[1], setImmediate('pending')]), 'pending');
					if (mode === 'later') stdin.write('beta\\n');
					else stdin.end();
				}
				const results = await Promise.all(pending);
				assert.equal(results.shift(), 'alpha');
				if (mode !== 'prebuffered' && (${handoff} || ['batch', 'later', 'short'].includes(mode)))
					assert.equal(results.shift(), 'beta');
				for (const error of results) {
					if (${handoff} || mode === 'error') assert.equal(error, failure);
					else assert.equal(error.message, mode === 'close' ? 'Input closed' : 'End of input');
				}
				if (${handoff}) {
					assert.deepEqual(counts(), before);
					assert.ok(stdin.isPaused());
					const retry = input({ prompt: '' });
					const fresh = mode === 'answered' ? '' : 'fresh';
					stdin.write(fresh + '\\n');
					assert.equal(await retry, fresh);
					if (mode === 'encoded') assert.equal(stdin.readableEncoding, 'utf8');
				}
				clearTimeout(timer);
				await setImmediate();
				assert.deepEqual(counts(), before);
				assert.ok(stdin.isPaused());
			`;
			const { stdout, stderr } = await promisify(childProcess.execFile)(
				process.execPath,
				['--input-type=module', '-e', script],
				{ timeout: 3000 },
			);
			a.equal(stderr, '');
			a.equal(stdout, '0123'.slice(0, count));
		});
	}

	s.test('piped input preserves UTF-8 lines across stream encodings', async a => {
		const url = new URL('./index.js', import.meta.url).href;
		const script = String.raw`
			import assert from 'node:assert/strict';
			import { PassThrough } from 'node:stream';
			import { input } from ${JSON.stringify(url)};
			const ask = () => input({ prompt: '' });
			for (const encoding of [null, 'utf8', 'hex', 'base64', 'base64url']) {
				for (const overlap of [false, true]) {
					const stdin = new PassThrough();
					if (encoding) stdin.setEncoding(encoding);
					Object.defineProperty(process, 'stdin', { value: stdin, configurable: true });
					const counts = () => ['data', 'end', 'error', 'close'].map(e => stdin.listenerCount(e));
					const before = counts();
					const clean = () => {
						assert.deepEqual(counts(), before);
						assert.ok(stdin.isPaused());
						assert.equal(stdin.readableEncoding, encoding);
					};
					const timer = setTimeout(() => assert.fail('pending: ' + encoding), 1000);
					const first = ask();
					const second = overlap && ask();
					stdin.write('alpha\nbeta\n');
					assert.equal(await first, 'alpha');
					assert.equal(await (second || ask()), 'beta');
					clean();
					stdin.write('one\n');
					const one = ask();
					const two = ask();
					stdin.write('two\n');
					assert.deepEqual(await Promise.all([one, two]), ['one', 'two']);
					clean();
					const bytes = Buffer.from('café\r');
					stdin.write(bytes.subarray(0, 4));
					const split = ask();
					stdin.write(bytes.subarray(4));
					assert.equal(await split, 'café');
					stdin.write('\nnext\n');
					assert.equal(await ask(), 'next');
					clean();
					const failure = new Error('failure');
					const good = ask();
					const saved = ask();
					const queued = ask().catch(e => e);
					stdin.write('good\n');
					queueMicrotask(() => {
						stdin.write('kept\n');
						stdin.emit('error', failure);
					});
					assert.equal(await good, 'good');
					assert.equal(await saved, 'kept');
					assert.equal(await queued, failure);
					clean();
					const failed = ask().catch(e => e);
					stdin.write('partial');
					stdin.emit('error', failure);
					stdin.write('fresh\n');
					assert.equal(await failed, failure);
					clean();
					assert.equal(await ask(), 'fresh');
					clean();
					const final = ask();
					stdin.end(overlap ? 'last\n' : 'last');
					assert.equal(await final, 'last');
					await assert.rejects(ask(), /End of input/);
					clean();
					clearTimeout(timer);
				}
			}
		`;
		const { stderr } = await promisify(childProcess.execFile)(
			process.execPath,
			['--input-type=module', '-e', script],
			{ timeout: 3000 },
		);
		a.equal(stderr, '');
	});

	s.test('piped input preserves split CRLF and UTF-8 across prompts', async a => {
		const url = new URL('./index.js', import.meta.url).href;
		const script = `
			import { PassThrough } from 'node:stream';
			import { input } from ${JSON.stringify(url)};
			const stdin = new PassThrough();
			Object.defineProperty(process, 'stdin', { value: stdin });
			const ask = () => input({ prompt: 'Name: ' });
			const first = ask();
			stdin.write('Alice\\r');
			console.log(await first);
			const second = ask();
			const bytes = Buffer.from('\\nBob\\n😀');
			stdin.write(bytes.subarray(0, -2));
			console.log(await second);
			const third = ask();
			stdin.end(bytes.subarray(-2));
			console.log(await third);
		`;
		const { stdout, stderr } = await promisify(childProcess.execFile)(
			process.execPath,
			['--input-type=module', '-e', script],
			{ timeout: 3000 },
		);
		a.equal(stderr, '');
		a.equal(stdout, 'Name: Alice\nName: Bob\nName: 😀\n');
	});

	const navigationKeys: [string[], string, boolean][] = [];
	for (const suffix of [
		'[A', '[B', '[C', '[D', 'OA', 'OB', 'OC', 'OD',
		'[H', '[F', 'OH', 'OF', '[3~',
	]) {
		const key = '\u001b' + suffix;
		navigationKeys.push([['ab' + key + 'c\r'], 'abc', false]);
		navigationKeys.push([['ab', ...key, 'c\r'], 'abc', true]);
	}

	for (const [chunks, value, raw = false] of [
		...navigationKeys,
		[['\u001b[3X\u001b[3\r'], '\u001b[3X\u001b[3'],
		[['\u001b[200~sample\u001b[201~\r'], 'sample'],
		[[...'\u001b[200~', 'sample', ...'\u001b[201~', '\r'], 'sample', true],
		[['a\u001b[200~', [0xf0, 0x9f], [0x98, 0x80], '\u001b[201~b\n'], 'a😀b'],
		[['\u001b[200~first\rsecond\u001b[201~'], 'first'],
		[['\u001b[202~\u001b[200X\u001b[201\r'], '\u001b[202~\u001b[200X\u001b[201'],
		[['\u001b[20\u001b[200~a\u001b[D\u001b[201~\bB\n'], '\u001b[20B'],
		[['[AOD😀\r'], '[AOD😀'],
		[['\u001b[X\u001bO\r'], '\u001b[X\u001bO'],
		[['a\u001b[D\b😀\r'], '😀'],
		[['example\r'], 'example'],
		[['example\n'], 'example'],
		[['example\r\nextra'], 'example'],
		[['exam', 'ple\r'], 'example'],
		[['examx\u007fple\r'], 'example'],
		[['examx', '\u007f', 'ple', '\r'], 'example'],
		[['exam😀\u007fple\r'], 'example'],
		[['exam😀', '\u007f', 'ple', '\r'], 'example'],
		[['examx\bple\r'], 'example'],
		[['A😀', '\b', 'B\r'], 'AB'],
		[['wrong\u0015right\r'], 'right'],
		[['A😀', '\u0015', '\n'], ''],
		[['\u0015\u0015text\r'], 'text'],
		[['alpha typo\u0017beta\r'], 'alpha beta'],
		[['alpha \t世', '界😀  ', '\u0017', '\r'], 'alpha \t', true],
		[['one two\u0017\u0017\u0017text\r'], 'text'],
		[['\b\r'], ''],
		[['\n'], ''],
	] satisfies [(string | number[])[], string, boolean?][]) {
		s.test(`masked input submits ${JSON.stringify(chunks)}`, async a => {
			const { status, stdout, stderr } = await maskedInput(chunks, undefined, raw);
			a.equal(stderr, '');
			a.equal(status, 0);
			const expected = {
				value,
				encoding: null,
				raw,
				paused: true,
				listeners: 0,
			};
			a.equal(stdout, `Password: \n${JSON.stringify(expected)}\n`);
		});
	}

	for (const raw of [false, true]) {
		for (const [chunk, value] of [
			['\u0004', null],
			['secret\u0015\u0004', null],
			['\u0004extra\u0003', null],
			['secret\u0004\r', 'secret'],
		] as const) {
			s.test('masked Ctrl+D ' + JSON.stringify(chunk) + ' raw=' + raw, async a => {
				const { status, stdout, stderr } = await maskedInput([chunk], undefined, raw);
				a.equal(stderr, '');
				a.equal(status, 0);
				const outcome = value === null ? { error: 'End of input' } : { value };
				const expected = {
					...outcome,
					encoding: null,
					raw,
					paused: true,
					listeners: 0,
				};
				const prompt = value === null ? 'Password: ' : 'Password: \n';
				a.equal(stdout, prompt + JSON.stringify(expected) + '\n');
			});
		}
	}

	for (const [interrupt, partial, raw] of [
		['end', '', false],
		['end', 'partial', false],
		['close', 'partial', false],
		['error', 'partial', false],
		['end', 'partial', true],
	] as const) {
		s.test(`masked input rejects ${interrupt} after "${partial}" (raw=${raw})`, async a => {
			const { status, stdout, stderr } = await maskedInput([partial], interrupt, raw);
			a.equal(stderr, '');
			a.equal(status, 0);
			const expected = {
				error: interrupt === 'error' ? 'original' : 'End of input',
				encoding: null,
				raw,
				paused: true,
				listeners: 0,
			};
			a.equal(stdout, `Password: ${JSON.stringify(expected)}\n`);
		});
	}

	for (const encoding of [null, 'utf8', 'latin1', 'hex', 'ascii', 'utf16le', 'base64', 'base64url'] as const) {
		for (const interrupt of [undefined, 'end', 'close', 'error'] as const) {
			s.test(`masked input preserves ${encoding} on ${interrupt ?? 'submit'}`, async a => {
				const chunks = [[0xf0, 0x9f], [0x98, 0x80], '\b', [0xf0, 0x9f], [0x98, 0x81]];
				if (!interrupt) chunks.push('\r');
				const { status, stdout, stderr } = await maskedInput(chunks, interrupt, false, encoding);
				a.equal(stderr, '');
				a.equal(status, 0);
				const outcome = interrupt
					? { error: interrupt === 'error' ? 'original' : 'End of input' }
					: { value: '😁' };
				const expected = { ...outcome, encoding, raw: false, paused: true, listeners: 0 };
				a.equal(stdout, `Password: ${interrupt ? '' : '\n'}${JSON.stringify(expected)}\n`);
			});
		}
	}

	for (const encoding of ['hex', 'latin1', 'utf16le', 'base64', 'base64url', 'ascii'] as const) {
		[false, true].forEach(complete => {
			s.test(`masked ${encoding} buffered input complete=${complete}`, async a => {
				const value = encoding === 'ascii' ? 'cafe' : 'café!';
				const bytes = Buffer.from(value + '\r');
				const split = complete ? bytes.length : 4;
				const chunks = complete ? [] : [[...bytes.subarray(split)]];
				const buffered = [...bytes.subarray(0, split)];
				const { status, stdout, stderr } = await maskedInput(chunks, undefined, true, encoding, buffered);
				a.equal(stderr, '');
				a.equal(status, 0);
				const expected = { value, encoding, raw: true, paused: true, listeners: 0 };
				a.equal(stdout, `Password: \n${JSON.stringify(expected)}\n`);
			});
		});
	}

	s.test('masked input cancels on pasted Ctrl+C before Enter', async a => {
		const { status, stdout } = await maskedInput(['exam\u0003ple\r']);
		a.equal(status, 130);
		a.equal(stdout, 'Password: ');
	});

	s.test('mkdirp rejects file targets and parents and allows retry', async a => {
		const dir = await mkdtemp('mkdirp-');
		const file = dir + '/file';
		const nested = file + '/child';
		try {
			await writeFile(file, 'original');
			await rejects(mkdirp(file), { code: 'EEXIST' });
			await rejects(mkdirp(nested), { code: /^(ENOTDIR|EEXIST|ENOENT)$/ });
			a.equal(await readFile(file, 'utf8'), 'original');

			await rm(file);
			a.equal(await mkdirp(nested), undefined);
			a.equal((await stat(nested)).isDirectory(), true);
			a.equal(await mkdirp(nested), undefined);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	s.test('mkdirp supports concurrent creation of a nested directory', async a => {
		const dir = await mkdtemp('mkdirp-');
		const nested = resolve(dir, 'parent', 'child');
		try {
			const results = await Promise.allSettled(
				Array.from({ length: 20 }, () => mkdirp(nested)),
			);
			for (const result of results) {
				a.equalValues(result, { status: 'fulfilled', value: undefined });
			}
			a.equal((await stat(nested)).isDirectory(), true);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	s.test('readJson accepts one leading BOM and preserves string values', async a => {
		const dir = await mkdtemp('read-json-');
		const file = dir + '/config.json';
		const settings = { compilerOptions: { strict: true }, name: 'a\uFEFFb' };
		const json = JSON.stringify(settings);
		try {
			await rejects(readJson(file), { code: 'ENOENT' });
			a.equal(await readJson(file, false), false);
			for (const prefix of ['', '\uFEFF']) {
				await writeFile(file, prefix + json);
				a.equalValues(await readJson(file), settings);
				a.equalValues(await readJson<unknown>(file, false), settings);
			}
			for (const invalid of ['\uFEFF\uFEFF' + json, ' \uFEFF' + json, '\uFEFF{']) {
				await writeFile(file, invalid);
				await rejects(readJson(file), SyntaxError);
				a.equal(await readJson(file, false), false);
			}
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	s.test('parseJson rejects a leading BOM', a => {
		a.throws(() => parseJson('\uFEFF{}'));
	});

	s.test('parseParameters', a => {
		const parameters = {
			help: { short: 'h', type: 'boolean', help: 'help' },
			version: { short: 'v', help: 'version' },
		} as const;

		a.test('single parameter', a => {
			const r1 = parseParameters(parameters, '-h');
			a.ok(r1.help);
			const r2 = parseParameters(parameters, '--help');
			a.ok(r2.help);
		});
		a.test('multiple short', a => {
			a.throws(() => {
				const r1 = parseParameters(parameters, '-hh');
				a.equal(r1.help, true);
			});

			const r2 = parseParameters(parameters, '-hv');
			a.equal(r2.help, true);
			a.equal(r2.version, true);
		});

		a.test('multiple long', a => {
			const r1 = parseParameters(parameters, '--version --help');
			a.ok(r1.help);
			a.ok(r1.version);
		});

		a.test('short with value', a => {
			const parameters = {
				help: { short: 'h', help: 'help', type: 'string' },
			} as const;
			const r1 = parseParameters(parameters, '-h test');
			a.equal(r1.help, 'test');
			const r2 = parseParameters(parameters, '-h = test');
			a.equal(r2.help, 'test');

			const r3 = parseParameters(parameters, '-h=test-val');
			a.equal(r3.help, 'test-val');

			const r4 = parseParameters(parameters, '-h= "test value"');
			a.equal(r4.help, 'test value');

			const r5 = parseParameters(parameters, '-h= "escaped \\" string"');
			a.equal(r5.help, 'escaped \\" string');
		});

		a.test('long with value', a => {
			const parameters = {
				version: { type: 'string', help: 'version' },
			} as const;

			const r1 = parseParameters(parameters, '--version test');
			a.equal(r1.version, 'test');
			const r2 = parseParameters(parameters, '--version test-with-dash');
			a.equal(r2.version, 'test-with-dash');
			const r3 = parseParameters(parameters, '--version=test');
			a.equal(r3.version, 'test');
			const r4 = parseParameters(parameters, '--version= "test value"');
			a.equal(r4.version, 'test value');

			const r5 = parseParameters(
				parameters,
				'--version "escaped \\" string"',
			);
			a.equal(r5.version, 'escaped \\" string');
		});

		a.test('Rest values', a => {
			const r1 = parseParameters(parameters, 'file/name.json');
			a.equal(r1.$[0], 'file/name.json');

			const r2 = parseParameters(parameters, '"file name.json"');
			a.equal(r2.$[0], 'file name.json');

			const r3 = parseParameters(parameters, '"file name.json" --help');
			a.equal(r3.$[0], 'file name.json');
			a.equal(r3.help, true);
		});
		a.test('Rest value with boolean', a => {
			const r4 = parseParameters(parameters, '--help "file name.json"');
			a.equal(r4.$[0], 'file name.json');
			a.equal(r4.help, true);

			const r5 = parseParameters(parameters, '--help filename');
			a.equal(r5.$[0], 'filename');
			a.equal(r5.help, true);
		});

		a.test('Complex strings', a => {
			const r = parseParameters(
				{
					browserUrl: {
						type: 'string',
						help: 'Browser runner initial URL',
					},
					startServer: {
						type: 'string',
						help: 'Start a server application while the tests are running',
					},
				},
				'--startServer "npm run start:test --prefix .." --browserUrl http://localhost:9009',
			);
			a.equal(r.browserUrl, 'http://localhost:9009');
			a.equal(r.startServer, 'npm run start:test --prefix ..');
			a.ok(r);
		});
	});

	s.test('DefaultParameters', a => {
		for (const flag of ['--config', '-c']) {
			const path = 'settings.json';
			for (const argv of [[flag, path], [flag + '=' + path]]) {
				const args = parseArgv(DefaultParameters, [...argv, 'run']);
				const config: string | undefined = args.config;
				a.equal(config, path);
				a.equalValues(args.$, ['run']);
			}
			a.equal(parseArgv(DefaultParameters, [flag]).config, '');
		}

		const path = 'my settings.json';
		const result = parseArgvHelp(DefaultParameters, ['-c', path, '-h'], {
			output() {},
		});
		a.equal(result.args.config, path);
		a.equal(result.args.help, true);
		a.ok(result.help.includes('-c, --config <string>'));
		a.equal(parseParameters(DefaultParameters, `--config "${path}"`).config, path);
		a.equal(parseArgv(DefaultParameters, []).config, undefined);
		a.throws(() => parseArgv(DefaultParameters, ['-c', path, '--config', path]));
	});

	s.test('parseArgv', a => {
		const numeric = {
			offset: { short: 'o', type: 'number', help: 'offset' },
			verbose: { short: 'v', type: 'boolean', help: 'verbose' },
		} as const;

		const options = {
			node: { short: 'n', type: 'boolean', help: 'node' },
			verbose: numeric.verbose,
			grep: { short: 'g', type: 'string', help: 'grep' },
		} as const;

		a.test('keeps empty positionals in order', a => {
			const argv = ['', 'a', '', '', 'b', ''];
			a.equalValues(parseArgv(options, argv).$, argv);
		});

		a.test('keeps positionals after boolean flags verbatim', a => {
			for (const flag of ['--node', '-n'])
				for (const value of ['', '"file"']) {
					const result = parseArgv(options, [flag, value]);
					a.equal(result.node, true);
					a.equalValues(result.$, [value]);
				}
		});

		a.test('keeps string option values verbatim', a => {
			for (const flag of ['--grep', '-g'])
				for (const value of ['', '"test"'])
					for (const argv of [[flag, value], [`${flag}=${value}`]]) {
						const result = parseArgv(options, argv);
						a.equal(result.grep, value);
						a.equalValues(result.$, []);
					}
		});

		a.test('grouped flags add no positionals', a => {
			const result = parseArgv(options, ['-nv']);
			a.equal(result.node, true);
			a.equal(result.verbose, true);
			a.equalValues(result.$, []);
		});

		a.test('consumes a trailing grouped option like a separate option', a => {
			const params = { ...options, ...numeric };
			for (const [short, value] of [
				['o', '42'],
				['o', '-12'],
				['g', 'a b'],
				['g', ''],
			] as const) {
				const rest = [value, 'first', 'second'];
				const grouped = parseArgv(params, ['-nv' + short, ...rest]);
				const separate = parseArgv(params, ['-n', '-v', '-' + short, ...rest]);
				a.equalValues(grouped, separate);
				a.equalValues(grouped.$, ['first', 'second']);
			}
		});

		a.test('binds inline values to the trailing grouped option', a => {
			const params = { ...options, ...numeric };
			const rest = ['file', '--', '-vg=literal'];
			for (const option of ['g=foo', 'g=', 'g=a=b', 'o=-12']) {
				const grouped = parseArgv(params, ['-v' + option, ...rest]);
				const separate = parseArgv(params, ['-v', '-' + option, ...rest]);
				a.equalValues(grouped, separate);
				a.equalValues(grouped.$, ['file', '-vg=literal']);
			}
		});

		a.test('looks up grouped inline options only once', a => {
			let reads = 0;
			const params = {
				verbose: {
					...options.verbose,
					get short() {
						reads++;
						return options.verbose.short;
					},
				},
				grep: options.grep,
			};
			const grouped = parseArgv(params, ['-vg=x']);
			const groupedReads = reads;
			reads = 0;
			a.equalValues(grouped, parseArgv(params, ['-v', '-g=x']));
			a.equal(groupedReads, reads);
		});

		a.test('applies repetition rules to grouped inline values', a => {
			const argv = ['-g=first', '-nvg=second'];
			const result = parseArgv(
				{ ...options, grep: { ...options.grep, many: true } },
				argv,
			);
			a.equalValues(result.grep ?? [], ['first', 'second']);
			a.throws(() => parseArgv(options, argv));
		});

		a.test('preserves other inline short forms', a => {
			for (const token of ['-vn=x', '-vxg=x', '-vgg=x'])
				a.equalValues(parseArgv(options, [token]), parseArgv(options, ['-v=x']));
		});

		a.test('leaves values positional after a non-boolean prefix', a => {
			const params = { ...options, ...numeric };
			const result = parseArgv(params, ['-ovg', 'first']);
			a.equal(result.grep, '');
			a.equalValues(result.$, ['first']);
		});

		a.test('respects -- after a grouped option', a => {
			const result = parseArgv(numeric, ['-vo', '--', '-12', '-v']);
			a.equal(result.offset, 0);
			a.equalValues(result.$, ['-12', '-v']);
		});

		a.test('accepts negative integers after numeric options', a => {
			const expected = parseArgv(numeric, ['--offset=-12']);
			a.equal(expected.offset, -12);
			for (const option of ['--offset', '-o']) {
				const result = parseArgv(numeric, [option, '-12']);
				a.equal(result.offset, expected.offset);
				a.equalValues(result.$, []);
			}
			const result = parseArgv(numeric, ['-o', '-1', '-v']);
			a.equal(result.offset, -1);
			a.equal(result.verbose, true);
			a.equalValues(result.$, []);
		});

		a.test('preserves declared digit flags after numeric options', a => {
			const digits = {
				...numeric,
				one: { short: '1', type: 'boolean', help: 'one' },
				two: { short: '2', type: 'boolean', help: 'two' },
			} as const;
			const grouped = parseArgv(digits, ['-vo', '-12']);
			a.equalValues(grouped, parseArgv(digits, ['-v', '-o', '-12']));
			for (const option of ['--offset', '-o']) {
				const single = parseArgv(digits, [option, '-1']);
				a.equal(single.offset, 0);
				a.equal(single.one, true);
				const cluster = parseArgv(digits, [option, '-12']);
				a.equal(cluster.offset, 0);
				a.equal(cluster.one, true);
				a.equal(cluster.two, true);
				const partial = parseArgv(digits, [option, '-13']);
				a.equal(partial.offset, -13);
				a.equal(partial.one, undefined);
				a.equal(parseArgv(digits, [option + '=-1']).offset, -1);
				a.equal(parseArgv(digits, [option + '=-12']).offset, -12);
			}
		});

		a.test('preserves signs and order for repeated numbers', a => {
			const result = parseArgv(
				{ offset: { ...numeric.offset, many: true } },
				['-o', '-1', '--offset', '2', '-o', '-12'],
			);
			a.equalValues(result.offset ?? [], [-1, 2, -12]);
			a.equalValues(result.$, []);
		});

		a.test('keeps flags and separators distinct from numbers', a => {
			const flags = parseArgv(numeric, ['--offset', '-v']);
			a.equal(flags.offset, 0);
			a.equal(flags.verbose, true);
			const rest = parseArgv(numeric, ['-o', '--', '-12']);
			a.equal(rest.offset, 0);
			a.equalValues(rest.$, ['-12']);
			a.throws(() => parseArgv(numeric, ['-o', '-12x']));
		});

		a.test('preserves multi-word values', a => {
			const parameters = {
				grep: { type: 'string', help: 'grep' },
				node: { type: 'boolean', help: 'node' },
			} as const;
			const result = parseArgv(parameters, [
				'--node',
				'--grep',
				'multiple short',
				'test.js',
			]);
			a.equal(result.node, true);
			a.equal(result.grep, 'multiple short');
			a.equal(result.$[0], 'test.js');
		});

		a.test('supports equals syntax', a => {
			const parameters = {
				grep: { type: 'string', help: 'grep' },
			} as const;
			const result = parseArgv(parameters, ['--grep=multiple short']);
			a.equal(result.grep, 'multiple short');

			const separatorValue = parseArgv(parameters, ['--grep=--', 'a']);
			a.equal(separatorValue.grep, '--');
			a.equalValues(separatorValue.$, ['a']);
		});

		a.test('supports short values and rest args', a => {
			const parameters = {
				help: { short: 'h', type: 'boolean', help: 'help' },
				grep: { short: 'g', type: 'string', help: 'grep' },
			} as const;
			const result = parseArgv(parameters, ['-h', '-g', 'multiple short', 'a']);
			a.equal(result.help, true);
			a.equal(result.grep, 'multiple short');
			a.equal(result.$[0], 'a');
		});

		a.test('keeps tokens after the first -- verbatim', a => {
			const parameters = {
				grep: { short: 'g', type: 'string', help: 'grep' },
			} as const;
			const suffix = ['--grep=literal', '-xyz', '--', '', '"quoted value"'];
			const result = parseArgv(parameters, [
				'-g',
				'smoke',
				'before',
				'--',
				...suffix,
			]);
			a.equal(result.grep, 'smoke');
			a.equalValues(result.$, ['before', ...suffix]);
		});
	});

	s.test('formatHelp', a => {
		const parameters = {
			help: { short: 'h', type: 'boolean', help: 'Show help.' },
			grep: { short: 'g', type: 'string', help: 'Filter specs.' },
			count: { type: 'number', help: 'Number of runs.' },
		} as const;

		a.equal(
			formatHelp(parameters),
			[
				'  -h, --help           Show help.',
				'  -g, --grep <string>  Filter specs.',
				'  --count <number>     Number of runs.',
			].join('\n'),
		);
	});

	s.test('parseArgvHelp', a => {
		const parameters = {
			help: { short: 'h', type: 'boolean', help: 'Show help.' },
			grep: { short: 'g', type: 'string', help: 'Filter specs.' },
		} as const;

		const result = parseArgvHelp(parameters, ['--help'], {
			output() {},
		});
		a.equal(result.handled, true);
		a.equal(result.args.help, true);
		a.equal(
			result.help,
			[
				'  -h, --help           Show help.',
				'  -g, --grep <string>  Filter specs.',
			].join('\n'),
		);

		const next = parseArgvHelp(parameters, ['--grep', 'smoke']);
		a.equal(next.handled, false);
		a.equal(next.args.grep, 'smoke');

		a.test('does not handle help flags after --', a => {
			for (const flag of ['--help', '-h']) {
				const output: string[] = [];
				const result = parseArgvHelp(parameters, ['--', flag], {
					output: text => output.push(text),
				});
				a.equal(result.handled, false);
				a.equal(result.args.help, undefined);
				a.equalValues(result.args.$, [flag]);
				a.equalValues(output, []);
			}
		});
	});

	s.test('sh decodes split stdout characters', async a => {
		const output = await captureOutput(stdout => {
			stdout.write(Buffer.from([0xe2]));
			stdout.write(Buffer.from([0x82, 0xac]));
		});
		a.equal(output, '€');
	});

	s.test('sh preserves split stderr characters on failure', async a => {
		const message = await captureOutput((_, stderr) => {
			stderr.write(Buffer.from([0xf0, 0x9f]));
			stderr.write(Buffer.from([0x98, 0x80]));
		}, 1).then(
			() => undefined,
			(error: Error) => error.message,
		);
		a.equal(message, '😀');
		await rejects(sh("printf ' ' >&2; exit 1"), { message: ' ' });
	});

	s.test('sh decodes interleaved pipes independently', async a => {
		const output = await captureOutput((stdout, stderr) => {
			stdout.write(Buffer.from([0xe2]));
			stderr.write(Buffer.from([0xc3]));
			stderr.write(Buffer.from([0xa9]));
			stdout.write(Buffer.from([0x82, 0xac]));
		});
		a.equal(output, 'é€');
	});

	s.test('sh flushes incomplete UTF-8 at EOF', async a => {
		const output = await captureOutput(stdout => {
			stdout.write(Buffer.from([0xe2, 0x82]));
		});
		a.equal(output, '�');
	});

	s.test('sh reports silent failures and preserves empty success', async a => {
		a.equal(await sh('exit 0'), '');
		await rejects(sh('exit 23'), {
			name: 'Error',
			message: 'Command failed with exit code 23',
		});
		await rejects(captureOutput(() => undefined, null, 'SIGTERM'), {
			name: 'Error',
			message: 'Command terminated by signal SIGTERM',
		});
	});

	s.test('sh rejects spawn errors', async a => {
		let error: unknown;
		try {
			await sh('true', { cwd: '/definitely/missing/cxl-sh-regression' });
		} catch (e) {
			error = e;
		}
		a.equal(error instanceof Error, true);
		if (error instanceof Error) {
			a.equal(getErrorCode(error), 'ENOENT');
		}
	});

	/*s.test('parseParametersArray', a => {
		const parameters = [
			{ short: 'h', name: 'help' },
			{ short: 'v', name: 'version' },
		];

		a.test('multiple short', a => {
			const r1 = parseParametersArray(parameters, '-hh');
			a.equal(r1.length, 2);
			a.equal(r1[0].name, 'help');
			a.equal(r1[1].name, 'help');

			const r2 = parseParametersArray(parameters, '-hv');
			a.equal(r2.length, 2);
			a.equal(r2[0].name, 'help');
			a.equal(r2[1].name, 'version');
		});

		a.test('multiple long', a => {
			const r1 = parseParametersArray(parameters, '--version --help');
			a.equal(r1.length, 2);
			a.equal(r1[0].name, 'version');
			a.equal(r1[1].name, 'help');
		});

		a.test('short with value', a => {
			const r1 = parseParametersArray(parameters, '-h test');
			a.equal(r1.length, 1);
			a.equal(r1[0].name, 'help');
			a.equal(r1[0].value, 'test');
			const r2 = parseParametersArray(parameters, '-h = test');
			a.equal(r2.length, 1);
			a.equal(r2[0].name, 'help');
			a.equal(r2[0].value, 'test');

			const r3 = parseParametersArray(parameters, '-h=test-val');
			a.equal(r3.length, 1);
			a.equal(r3[0].name, 'help');
			a.equal(r3[0].value, 'test-val');

			const r4 = parseParametersArray(parameters, '-h= "test value"');
			a.equal(r4.length, 1);
			a.equal(r4[0].name, 'help');
			a.equal(r4[0].value, 'test value');

			const r5 = parseParametersArray(
				parameters,
				'-h= "escaped \\" string"'
			);
			a.equal(r5.length, 1);
			a.equal(r5[0].name, 'help');
			a.equal(r5[0].value, 'escaped \\" string');
		});

		a.test('long with value', a => {
			const r1 = parseParametersArray(parameters, '--version test');
			a.equal(r1.length, 1);
			a.equal(r1[0].name, 'version');
			a.equal(r1[0].value, 'test');
			const r2 = parseParametersArray(
				parameters,
				'--version test-with-dash'
			);
			a.equal(r2.length, 1);
			a.equal(r2[0].name, 'version');
			a.equal(r2[0].value, 'test-with-dash');
			const r3 = parseParametersArray(parameters, '--version=test');
			a.equal(r3.length, 1);
			a.equal(r3[0].name, 'version');
			a.equal(r3[0].value, 'test');
			const r4 = parseParametersArray(parameters, '--help= "test value"');
			a.equal(r4.length, 1);
			a.equal(r4[0].name, 'help');
			a.equal(r4[0].value, 'test value');

			const r5 = parseParametersArray(
				parameters,
				'--help "escaped \\" string"'
			);
			a.equal(r5.length, 1);
			a.equal(r5[0].name, 'help');
			a.equal(r5[0].value, 'escaped \\" string');
		});

		a.test('Rest values', a => {
			const r1 = parseParametersArray(parameters, 'file/name.json');
			a.equal(r1.length, 1);
			a.equal(r1[0].name, '*');
			a.equal(r1[0].value, 'file/name.json');

			const r2 = parseParametersArray(parameters, '"file name.json"');
			a.equal(r2.length, 1);
			a.equal(r2[0].name, '*');
			a.equal(r2[0].value, 'file name.json');
		});
	});*/
});

import { spec } from '@cxl/spec';
import type { BenchmarkData, JsonResult, TestApi } from '@cxl/spec';
import browserRunner, {
	collectCoverage,
	processFigure,
	ProxyManager,
	startCoverage,
} from './runner-puppeteer.js';
import type { CDPSession, ConnectionTransport } from 'puppeteer';
import * as puppeteer from 'puppeteer';
import { type Coverage, type Report, generateReport } from './report.js';
import { mergeScriptFunctions } from './coverage.js';
import { parseGrep } from './grep.js';
import { getNodeBenchmarkEnvironment, processBenchmarks } from './benchmark.js';
import { run } from './runner.js';
import type {} from './runner-node.js';
import {
	renderSpecificationDocument,
	specificationCss,
} from './specification.js';
import { createHash } from 'crypto';
import { PNG } from 'pngjs';
import { link, mkdir, mkdtemp, readdir, readFile, readlink, rename, rm, stat, symlink, writeFile } from 'fs/promises';
import { existsSync } from 'fs';
import { execFile, type ChildProcess } from 'child_process';
import { channel } from 'node:diagnostics_channel';
import { once } from 'node:events';
import { setImmediate as nextTurn, setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'http';
import { tmpdir } from 'os';
import { basename, join, resolve } from 'path';
import { rejects, throws } from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

function registerCrashingService(manager: ProxyManager, args: string[]) {
	const spawned = channel('child_process');
	let child: ChildProcess | undefined;
	const capture = (event: unknown) => {
		child = (event as { process: ChildProcess }).process;
	};
	spawned.subscribe(capture);
	try {
		const registration = manager.register({
			type: 'proxyService',
			route: '/api',
			server: {
				target: 'http://127.0.0.1:8123',
				command: process.execPath,
				args,
			},
			ownerId: 1,
			registrationId: 1,
		});
		if (!child?.stdout || !child.stderr)
			throw new Error('Expected piped stdio for managed service');
		return { registration, child, stdout: child.stdout, stderr: child.stderr };
	} finally {
		spawned.unsubscribe(capture);
	}
}

function assertPortAvailable(port: number) {
	const server = createServer();
	return new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(port, '127.0.0.1', () => {
			server.close(error => (error ? reject(error) : resolve()));
		});
	});
}

const cliImportMap = `data:text/javascript,${encodeURIComponent(`
import { registerImportMap } from ${JSON.stringify(new URL('./importmap.js', import.meta.url).href)};
registerImportMap(
	{ imports: { '@cxl/program': '../program/index.js', '@cxl/spec': '../spec/index.js' } },
	${JSON.stringify(import.meta.dirname)},
);`)}`;

function stopOnAbort(child: ChildProcess, signal: AbortSignal) {
	const stop = () => child.kill('SIGKILL');
	signal.addEventListener('abort', stop, { once: true });
	child.once('close', () => signal.removeEventListener('abort', stop));
}

function runFailingCli(
	args: string[],
	nodeFlags: string[] = [],
	env: NodeJS.ProcessEnv = process.env,
	timeout?: number,
	cwd = import.meta.dirname,
	signal?: AbortSignal,
) {
	signal?.throwIfAborted();
	return new Promise<{ stdout: string; stderr: string; code?: string | number }>(resolve => {
		const child = execFile(
			process.execPath,
			[
				...nodeFlags,
				'--import',
				cliImportMap,
				join(import.meta.dirname, 'index.js'),
				...args,
			],
			{ cwd, env, timeout, killSignal: 'SIGKILL' },
			(error, stdout, stderr) => resolve({ stdout, stderr, code: error?.code ?? error?.signal ?? undefined }),
		);
		if (signal) stopOnAbort(child, signal);
	});
}

function runFailingNode(script: string) {
	return new Promise<{ killed: boolean; stderr: string }>(resolve => {
		execFile(
			process.execPath,
			['--input-type=module', '--eval', script],
			{ cwd: import.meta.dirname, timeout: 1000, killSignal: 'SIGKILL' },
			(error, _stdout, stderr) =>
				resolve({ killed: !!error?.killed, stderr }),
		);
	});
}

const suite = {
	name: 'suite',
	failureCount: 0,
	testCount: 1,
	results: [
		{
			success: true,
			failureMessage: '',
		},
	],
	tests: [],
	only: [],
	runTime: 0,
	timeout: 1000,
};

const benchmarkOptions = {
	warmup: 0,
	sampleTime: 1,
	samples: 3,
	maxRegression: 10,
};

function benchmarkSuite(median: number, sampleTime = 1): JsonResult {
	const data: BenchmarkData = {
		type: 'benchmark',
		iterations: 10,
		values: [median, median, median],
		median,
		mad: 0,
		p75: median,
		p95: median,
		operationsPerSecond: 1000 / median,
		options: { ...benchmarkOptions, sampleTime },
	};
	return {
		name: 'suite',
		results: [],
		tests: [
			{
				name: 'case',
				results: [
					{
						success: true,
						failureMessage: 'Benchmark completed',
						data,
					},
				],
				tests: [],
				only: [],
				runTime: 0,
				timeout: 1000,
			},
		],
		only: [],
		runTime: 0,
		timeout: 1000,
	};
}

const environment = {
	browser: 'Chrome/1',
	platform: 'test',
	architecture: 'arm64',
	cpu: 'cpu-a',
	gpu: 'gpu-a',
	profile: 'default',
};

const browserImportmap = JSON.stringify({
	imports: { '@cxl/spec': '/spec/index.js' },
});
const rootBrowserImportmap = JSON.stringify({
	imports: { '@cxl/spec': '/dist/spec/index.js' },
});

function expectedCoverage(files: string[]) {
	return Promise.all(
		files.map(async file => ({
			url: `/spec-runner/${file}`,
			functions: [
				{
					functionName: '',
					isBlockCoverage: true,
					ranges: [
						{
							startOffset: 0,
							endOffset: (await readFile(file, 'utf8')).length,
							count: 0,
						},
					],
				},
			],
		})),
	);
}

async function runBrowserFixture(dir: string, signal: AbortSignal, hardTimeout = 4000): Promise<Report> {
	await writeFile(
		join(dir, 'driver.mjs'),
		`import { writeFile } from 'node:fs/promises';
import { registerImportMap } from '../importmap.js';
registerImportMap({ imports: { '@cxl/program': '../../program/index.js' } }, process.cwd());
const { run } = await import('../runner.js');
await writeFile('clock.js', 'export const started = ' + Date.now());
const report = await run({
	entryFile: './test.js',
	importmap: ${JSON.stringify(browserImportmap)},
	reportPath: 'test-report.json',
	vfsRoot: '../..',
	hardTimeout: ${hardTimeout},
	sources: new Map(),
	log: () => {},
});
process.stdout.write(JSON.stringify(report), () => process.exit(0));`,
	);
	signal.throwIfAborted();
	const driver = promisify(execFile)(process.execPath, ['driver.mjs'], {
		cwd: dir,
		timeout: hardTimeout + 250,
		killSignal: 'SIGKILL',
	});
	stopOnAbort(driver.child, signal);
	const { stdout } = await driver;
	const report: Report = JSON.parse(stdout);
	return report;
}

const tester = spec('tester', s => {
	s.test('parseGrep preserves indices and case flags', a => {
		a.equal(parseGrep('/checkout/d')?.flags, 'd');
		const grep = parseGrep('/checkout/di');
		a.equal(grep?.flags, 'di');
		a.ok(grep?.test('suite CHECKOUT'));
	});

	s.test('parseGrep filters a suite by Unicode set intersection', async a => {
		const ran: string[] = [];
		const suite = spec('suite', group => {
			for (const name of ['checkout abc', 'checkout é'])
				group.test(name, t => {
					ran.push(name);
					t.ok(true);
				});
		});
		await suite.run(parseGrep('/checkout [\\p{Letter}&&\\p{ASCII}]+/v'));
		a.equalValues(ran, ['checkout abc']);
	});

	s.test('parseGrep validates flags and preserves existing patterns', a => {
		throws(() => parseGrep('/checkout/dd'), SyntaxError);
		throws(() => parseGrep('/checkout/uv'), SyntaxError);
		a.ok(parseGrep('/checkout/i')?.test('CHECKOUT'));
		a.ok(parseGrep('check.out')?.test('check-out'));
		a.ok(parseGrep('/checkout/z')?.test('/checkout/z'));
		a.equal(parseGrep(), undefined);
		a.equal(parseGrep(''), undefined);
	});

	for (const explicit of [true, false]) {
		s.test('attribute nested Node coverage ' + (explicit ? 'with' : 'without') + ' vfsRoot', async a => {
			const root = await mkdtemp(join(import.meta.dirname, 'node-root-'));
			try {
				const dir = join(root, 'dist/pkg/lib');
				await mkdir(dir, { recursive: true });
				const entryFile = join(dir, 'suite.js');
				await writeFile(join(dir, 'index.js'), 'export const value = 42;');
				await writeFile(entryFile, `import { spec } from ${JSON.stringify(import.meta.resolve('@cxl/spec'))};
import { value } from './index.js';
export default spec('nested', s => s.test('value', t => t.equal(value, 42)));`);
				const report = await run({
					node: true,
					entryFile,
					vfsRoot: explicit ? root : undefined,
					expectedCoverageFiles: ['/dist/pkg/index.js', '/dist/pkg/lib/index.js', '/dist/pkg/lib/suite.js']
						.map(url => ({ url, functions: [] })),
					reportPath: join(root, 'report.json'),
					sources: new Map(),
					log: () => {},
				});
				a.ok(report.success);
				a.equalValues(report.coverage?.map(file => file.url), ['index.js', '/dist/pkg/index.js']);
				a.ok((report.coverage?.[0]?.blockCovered ?? 0) > 0);
			} finally {
				await rm(root, { recursive: true, force: true });
			}
		});
	}

	s.test('combine Node coverage across repeated imports', async a => {
		async function collect(instance: string) {
			const dir = await mkdtemp(join(import.meta.dirname, 'node-imports-'));
			try {
				const entryFile = join(dir, 'suite.js');
				await writeFile(join(dir, 'lib.js'), `export function once() { return 1; }
export function choose(value) { return value ? 1 : 2; }
export function unused() { return 0; }`);
				await writeFile(entryFile, `import { spec } from ${JSON.stringify(import.meta.resolve('@cxl/spec'))};
import * as first from './lib.js?a';
import * as second from './lib.js?b';
export default spec('imports', s => s.test('calls', t => {
	t.equal(${instance}.once(), 1);
	t.equal(first.choose(true), 1);
	t.equal(second.choose(false), 2);
}));`);
				const report = await run({
					node: true,
					entryFile,
					reportPath: join(dir, 'report.json'),
					sources: new Map(),
					log: () => {},
				});
				a.ok(report.success);
				a.equalValues(report.coverage?.map(file => file.url), ['lib.js']);
				const functions = report.coverage?.[0]?.functionReports;
				a.equalValues(functions?.filter(f => f.functionName === 'once').map(f => f.covered), [true]);
				a.equal(functions?.find(f => f.functionName === 'choose')?.blockCoveragePct, 100);
				a.equal(functions?.find(f => f.functionName === 'unused')?.covered, false);
				return report.summary.coverage;
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		}
		a.equalValues(await collect('first'), await collect('second'));
	});

	s.test('exclude nested Node suite from coverage', async a => {
		const dir = await mkdtemp(join(import.meta.dirname, 'node-entry-'));
		try {
			const entryFile = join(dir, 'suite.js');
			await writeFile(join(dir, 'lib.js'), 'export const value = 42;');
			await writeFile(entryFile, `import { spec } from ${JSON.stringify(import.meta.resolve('@cxl/spec'))};
import { value } from './lib.js';
export default spec('nested', s => s.test('value', t => t.equal(value, 42)));`);
			const report = await run({
				node: true,
				entryFile,
				reportPath: join(dir, 'report.json'),
				sources: new Map(),
				log: () => {},
			});
			a.ok(report.success);
			a.equalValues(report.coverage?.map(file => file.url), ['lib.js']);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	function fixtureTest(name: string, runFixture: (a: TestApi, signal: AbortSignal) => Promise<void>) {
		s.test(name, async a => {
			const work = runFixture(a, AbortSignal.timeout(4750));
			a.afterAll(() => work.catch(() => undefined));
			await work;
		});
	}

	fixtureTest('browser CLI inline importmap', async (a: TestApi, signal) => {
		const dir = await mkdtemp(join(import.meta.dirname, 'importmap-cli-'));
		try {
			await writeFile(join(dir, 'suite.js'), `import { spec } from '@cxl/spec';
export default spec('mapped suite', s => s.test('mapped assertion', t => t.ok(true)));`);
			const { code, stdout, stderr } = await runFailingCli([
				'--importmap', browserImportmap, './suite.js', '--vfsRoot', '../..', '--ignoreCoverage',
			], [], process.env, 10000, dir, signal);
			a.assert(code === undefined, stdout + stderr);
			const report: Report = JSON.parse(await readFile(join(dir, 'test-report.json'), 'utf8'));
			a.ok(report.success);
			a.equal(report.testReport.name, 'mapped suite');
			a.equalValues(report.testReport.tests.map(test => test.name), ['mapped assertion']);
			a.equal(report.testReport.tests[0]?.results[0]?.success, true);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	fixtureTest('Node CLI ignores browser importmap', async (a, signal) => {
		const dir = await mkdtemp(join(import.meta.dirname, 'node-importmap-'));
		try {
			await writeFile(join(dir, 'suite.js'), `import { spec } from '@cxl/spec';
export default spec('node suite', s => s.ok(true));`);
			const { code, stdout, stderr } = await runFailingCli([
				'--node', '--importmap', browserImportmap, './suite.js', '--ignoreCoverage',
			], [], process.env, 5000, dir, signal);
			a.equal(code, undefined, stdout + stderr);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	async function figureFixture(a: TestApi, root: string, signal: AbortSignal) {
		const dir = await mkdtemp(join(import.meta.dirname, 'baseline-'));
		const path = (...parts: string[]) => join(dir, ...parts);
		await mkdir(path('reports'));
		async function entry(file: string, name: string, color: string) {
			await writeFile(path(file), `import { spec } from '../../spec/index.js';
export default spec('suite', s => {
	s.figure('${name}', '<div style="height:16px;background:${color}"></div>');
});`);
		}
		async function snapshot() {
			if (!existsSync(path(root))) return [];
			const files = await readdir(path(root), { recursive: true, withFileTypes: true });
			return Promise.all(files.filter(f => f.name.endsWith('.png')).map(async f => {
				const file = join(f.parentPath, f.name);
				return [file, f.isFile() ? createHash('sha256').update(await readFile(file)).digest('hex') : 'link or directory'];
			}));
		}
		async function verifyFiles(actualPath: string, baselinePath: string) {
			const actual = await stat(resolve(dir, actualPath));
			a.equal(actual.nlink, 1);
			if (existsSync(resolve(dir, baselinePath))) {
				const baseline = await stat(resolve(dir, baselinePath));
				a.ok(actual.ino !== baseline.ino || actual.dev !== baseline.dev);
			}
		}

		async function capture(name: string, color: 'red' | 'blue', updateBaselines = false) {
			const before = await snapshot();
			const cwd = process.cwd();
			process.chdir(dir);
			try {
				const result = await processFigure(
					{ type: 'figure', name, domId: 'sample', html: '' },
					{
						entryFile: 'a.js', reportPath: 'test-report.json',
						baselinePath: root, updateBaselines, sources: new Map(), log: () => {},
					},
					signal,
					async () => {
						a.equal(name, 'sample', 'Only safe paths should reach capture');
						const image = new PNG({ width: 1, height: 1 });
						image.data.writeUInt32BE(color === 'red' ? 0xff0000ff : 0x0000ffff);
						return PNG.sync.write(image);
					},
				);
				const data = result.data;
				a.assert(data?.type === 'figure' && data.actual && data.baseline, 'Expected figure evidence');
				await verifyFiles(data.actual, data.baseline);
				return result;
			} finally {
				process.chdir(cwd);
				if (!updateBaselines) a.equalValues(await snapshot(), before);
			}
		}

		async function check(success: boolean, update = false, parallel = false) {
			const before = await snapshot();
			const { code, stdout, stderr } = await runFailingCli([
				'./a.js', ...(parallel ? ['./b.js'] : []), '--vfsRoot', '../..',
				'--ignoreCoverage', '--documentPath', 'reports/result.html',
				...(root ? ['--baselinePath', root] : []),
				...(update ? ['--updateBaselines'] : []),
			], [], process.env, 10000, dir, signal);
			signal.throwIfAborted();
			a.equal(code, success ? undefined : 1, stdout + stderr);
			if (root && !update) {
				a.equalValues(await snapshot(), before);
				const report: Report = JSON.parse(await readFile(path('test-report.json'), 'utf8'));
				a.equal(report.success, success);
				const suites = parallel ? report.testReport.tests : [report.testReport];
				for (const suite of suites) {
					const data = suite.tests[0]?.results[0]?.data;
					if (data?.type !== 'figure' || !data.actual || !data.baseline) continue;
					await verifyFiles(data.actual, data.baseline);
				}
			}
			return stdout + stderr;
		}
		return { path, entry, check, capture, clean: () => rm(dir, { recursive: true, force: true }) };
	}

	for (const root of ['refs', './spec', 'alias'])
		fixtureTest('figure baseline approval ' + root, async (a, signal) => {
			const { path, capture, clean } = await figureFixture(a, root, signal);
			try {
				if (root === 'alias') {
					await mkdir(path('spec'));
					await symlink('spec', path(root));
				}
				const missing = await capture('sample', 'red');
				a.equal(missing.success, false);
				const message = missing.failureMessage;
				a.ok(message.includes('sample.png') && message.includes('ENOENT') && message.includes('--updateBaselines'));
				if (root === 'refs') a.equal(await pixel(path('spec/sample.png')), 'ff0000');
				a.ok((await capture('sample', 'red', true)).success);
				a.ok((await capture('sample', 'red')).success);
				for (let i = 0; i < 2; i++) {
					const mismatch = await capture('sample', 'blue');
					a.equal(mismatch.success, false);
					a.equal(mismatch.failureMessage, 'Screenshot should match baseline');
				}
				a.ok((await capture('sample', 'blue', true)).success);
				a.ok((await capture('sample', 'blue')).success);
			} finally {
				await clean();
			}
		});

	fixtureTest('figure baseline read errors', async (a, signal) => {
		const { path, capture, clean } = await figureFixture(a, 'refs', signal);
		try {
			a.ok((await capture('sample', 'red', true)).success);
			const file = path('refs/sample.png');
			await rename(file, path('saved'));
			await mkdir(file);
			const error = await capture('sample', 'red');
			a.equal(error.success, false);
			a.ok(error.failureMessage.includes('refs/sample.png') && error.failureMessage.includes('EISDIR'));
			await rm(file, { recursive: true });
			await rename(path('saved'), file);
			a.ok((await capture('sample', 'red')).success);
		} finally {
			await clean();
		}
	});

	for (const scenario of ['missing', 'match', 'change', 'unsafe'])
		fixtureTest('figure baseline CLI ' + scenario, async (a, signal) => {
			const { entry, check, clean } = await figureFixture(a, 'refs', signal);
			try {
				await entry('a.js', scenario === 'unsafe' ? '../external' : 'sample', 'red');
				if (scenario === 'match' || scenario === 'change') await check(true, true);
				if (scenario === 'change') await entry('a.js', 'sample', 'blue');
				const output = await check(scenario === 'match');
				if (scenario === 'missing')
					a.ok(output.includes('sample.png') && output.includes('ENOENT') && output.includes('--updateBaselines'));
				if (scenario === 'unsafe') a.ok(output.includes('Unsafe figure path'));
				if (scenario === 'change') a.ok(output.includes('Screenshot should match baseline'));
			} finally {
				await clean();
			}
		});

	async function pixel(file: string) {
		const png = PNG.sync.read(await readFile(file));
		return png.data.subarray(0, 3).toString('hex');
	}

	fixtureTest('figure baseline capture only', async (a, signal) => {
		const { path, entry, check, clean } = await figureFixture(a, '', signal);
		try {
			await entry('a.js', 'sample', 'red');
			await check(true);
			a.equal(await pixel(path('spec/sample.png')), 'ff0000');
		} finally {
			await clean();
		}
	});

	fixtureTest('figure baseline rejects duplicate destinations within one entry', async (a, signal) => {
		const { path, check, clean } = await figureFixture(a, 'refs', signal);
		try {
			await writeFile(path('a.js'), `import { spec } from '../../spec/index.js';
export default spec('suite', s => {
	s.figure('sample', '<div style="height:16px;background:red"></div>');
	s.figure('/sample', '<div style="height:16px;background:blue"></div>');
	s.figure('other', '<div style="height:16px;background:blue"></div>');
});`);
			a.ok((await check(false, true)).includes('Duplicate figure output'));
			a.equal(await pixel(path('refs/sample.png')), 'ff0000');
			a.equal(await pixel(path('refs/other.png')), '0000ff');
		} finally {
			await clean();
		}
	});

	fixtureTest('figure baseline parallel evidence', async (a, signal) => {
		const { path, entry, check, clean } = await figureFixture(a, 'refs', signal);
		try {
			await entry('a.js', 'first', 'red');
			await entry('b.js', 'second', 'blue');
			await check(true, true, true);
			await mkdir(path('spec'), { recursive: true });
			await rm(path('spec/first.png'), { force: true });
			await symlink('../refs/second.png', path('spec/first.png'));
			await entry('a.js', 'first', 'lime');
			await entry('b.js', 'second', 'yellow');
			await check(false, false, true);
			const report: Report = JSON.parse(await readFile(path('test-report.json'), 'utf8'));
			const html = await readFile(path('reports/result.html'), 'utf8');
			const images = [...html.matchAll(/<img src="([^"]+)"/g)];
			a.equal(images.length, 4);
			const expected = ['00ff00', 'ff0000', 'ffff00', '0000ff'];
			const files = report.testReport.tests.flatMap(suite => {
				const data = suite.tests[0]?.results[0]?.data;
				if (data?.type !== 'figure' || !data.actual || !data.baseline) throw Error('Missing evidence');
				return [resolve(path(), data.actual), resolve(path(), data.baseline)];
			});
			a.equalValues(await Promise.all(files.map(pixel)), expected);
			a.equalValues(await Promise.all(images.map(m => pixel(resolve(path('reports'), m[1] ?? '')))), expected);
			await entry('b.js', '/first', 'blue');
			a.ok((await check(false, false, true)).includes('Duplicate figure output'));
		} finally {
			await clean();
		}
	});

	fixtureTest('figure baseline case variants follow filesystem identity', async (a, signal) => {
		const { path, entry, check, clean } = await figureFixture(a, 'refs', signal);
		try {
			await entry('a.js', 'Save', 'red');
			await entry('b.js', 'save', 'blue');
			await mkdir(path('refs'));
			await writeFile(path('refs/probe'), '');
			const distinct = !existsSync(path('refs/PROBE'));
			const output = await check(distinct, true, true);
			if (distinct) {
				a.equal(await pixel(path('refs/Save.png')), 'ff0000');
				a.equal(await pixel(path('refs/save.png')), '0000ff');
			} else a.ok(output.includes('Duplicate figure output'));
		} finally {
			await clean();
		}
	});

	fixtureTest('figure baseline rejects ambiguous case in an empty destination', async (a, signal) => {
		const { path, entry, check, clean } = await figureFixture(a, 'refs', signal);
		try {
			await mkdir(path('refs'));
			await entry('a.js', 'Save', 'red');
			await entry('b.js', 'save', 'blue');
			a.ok((await check(false, false, true)).includes('Duplicate figure output'));
		} finally {
			await clean();
		}
	});

	fixtureTest('figure baseline rejects escapes', async (a, signal) => {
		const { path, capture, clean } = await figureFixture(a, 'refs', signal);
		try {
			await mkdir(path('refs'));
			await symlink('..', path('refs/out'));
			await writeFile(path('existing.png'), 'protected');
			await symlink('../existing.png', path('refs/link.png'));
			for (const name of ['../external', 'out/external', 'link']) {
				for (const update of [false, true])
					await rejects(capture(name, 'red', update), /Unsafe figure (path|symlink)/);
				a.ok(!existsSync(path('external.png')));
				a.equal(await readFile(path('existing.png'), 'utf8'), 'protected');
			}
		} finally {
			await clean();
		}
	});

	s.test('parallel suites cannot overwrite another capture', async a => {
		const outputs: string[] = [];
		try {
			const report = await run({
				entryFile: './test-parallel-element.js',
				additionalEntries: ['./test-parallel-figure.js'],
				importmap: browserImportmap,
				vfsRoot: '..',
				ignoreCoverage: true,
				sources: new Map(),
				reportPath: 'test-report.json',
				onGeneratedFile: path => outputs.push(path),
				log: () => {},
			});
			a.equal(report.summary.failureCount, 1);
			a.ok(JSON.stringify(report.testReport).includes('Duplicate figure output:'));
			a.equalValues(outputs, ['spec/parallel-duplicate.png']);
		} finally {
			await Promise.all(outputs.map(path => rm(path, { force: true })));
		}
	});

	s.test('browser concurrency defaults to five and one runs serially', async a => {
		const dir = await mkdtemp(join(import.meta.dirname, 'browser-limit-'));
		try {
			await writeFile(join(dir, 'test.js'), `import { spec } from '@cxl/spec';
export default spec('limit', s => {
	let active = 0, peak = 0;
	for (let i = 0; i < 7; i++) s.test('ordinary ' + i, async t => {
		peak = Math.max(peak, ++active);
		await new Promise(resolve => setTimeout(resolve, 10));
		active--;
		t.ok(true);
	});
	s.afterAll(() => s.ok(true, String(peak)));
});`);
			for (const concurrency of [undefined, 1]) {
				const report = await run({
					entryFile: `./${basename(dir)}/test.js`,
					concurrency,
					importmap: browserImportmap,
					vfsRoot: '..',
					ignoreCoverage: true,
					sources: new Map(),
					reportPath: 'test-report.json',
					log: () => {},
				});
				a.ok(report.success, JSON.stringify(report.testReport));
				a.equal(report.testReport.results[0]?.message, String(concurrency ?? 5));
			}
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	s.test('a cancelled capture releases its page without cancelling its peer', async a => {
		const dir = await mkdtemp(join(import.meta.dirname, 'parallel-cancel-'));
		const fixture = basename(dir);
		const outputs: string[] = [];
		try {
			for (const name of ['slow', 'healthy', 'later'])
				await writeFile(join(dir, name + '.js'), `import { spec } from '@cxl/spec';
export default spec('${name}', s => {
	${name === 'slow' ? "s.setTimeout(80); sessionStorage.setItem('old', 'yes');" : "s.equal(sessionStorage.getItem('old'), null);"}
	s.figure('${fixture}-${name}', '<p>Screenshot</p>');
});`);
			const report = await run({
				entryFile: `./${fixture}/slow.js`,
				additionalEntries: [`./${fixture}/healthy.js`, `./${fixture}/later.js`],
				concurrency: 2,
				importmap: browserImportmap,
				vfsRoot: '..',
				sources: new Map(),
				reportPath: 'test-report.json',
				onGeneratedFile: path => outputs.push(path),
				log: () => {},
			});
			a.equal(report.summary.failureCount, 1);
			a.equal(report.testReport.tests[0]?.tests[0]?.results[0]?.failureMessage,
				`Async test "${fixture}-slow" timed out after 80ms`);
			a.equalValues(outputs.sort(), [`spec/${fixture}-healthy.png`, `spec/${fixture}-later.png`]);
		} finally {
			await rm(dir, { recursive: true, force: true });
			await Promise.all(outputs.map(path => rm(path, { force: true })));
		}
	});

	s.test('browser slots overlap isolated input and figures and reuse pages', async (a: TestApi) => {
		const dir = await mkdtemp(join(import.meta.dirname, 'parallel-'));
		const fixture = basename(dir);
		const files = [0, 1, 2].map(i => `./${fixture}/entry-${i}.js`);
		const outputs: string[] = [];
		const requests: string[] = [];
		const pending = new Map<string, () => void>();
		const server = createServer((request, response) => {
			const path = request.url ?? '';
			requests.push(path);
			const phase = path.split('/')[1] ?? '';
			if (phase === 'figure') {
				response.setHeader('content-type', 'image/svg+xml');
				response.write('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
			}
			const first = pending.get(phase);
			if (first) {
				first();
				pending.delete(phase);
			} else if (!path.endsWith('/2')) {
				pending.set(phase, () => { response.end(); });
				return;
			}
			response.end();
		});
		try {
			server.listen(0, '127.0.0.1');
			await once(server, 'listening');
			const address = server.address();
			a.assert(address && typeof address !== 'string', 'Expected a TCP address');
			await writeFile(join(dir, 'label.js'), 'export function label(i) { return "item" + i; }');
			for (const [i, file] of files.entries())
				await writeFile(file, `import { spec } from '@cxl/spec';
import { label } from './label.js';
export default spec('suite ${i}', async s => {
	const value = label(${i});
	await s.proxy('/fixture', 'http://127.0.0.1:${address.port}');
	s.test('excluded', t => t.ok(false));
	s.testElement('input', async t => {
		const input = document.createElement('input');
		t.dom.append(input);
		await t.action({ type: 'type', element: input, value });
		const url = URL.createObjectURL(new Blob([
			"onconnect = e => fetch('https://cxl-tester/fixture/input/${i}').then(r => e.ports[0].postMessage(r.ok), () => e.ports[0].postMessage(false))"
		], {type: 'text/javascript'}));
		const worker = new SharedWorker(url);
		t.ok(await new Promise(resolve => worker.port.onmessage = e => resolve(e.data)));
		worker.port.close();
		URL.revokeObjectURL(url);
		t.ok(document.hasFocus());
		t.equal(document.activeElement, input);
		t.equal(input.value, value);
		t.figure('${fixture}-${i}', '<img alt="" src="/fixture/figure/${i}">');
	});
});`);
			const report = await run({
				entryFile: files[0] ?? '',
				additionalEntries: files.slice(1),
				concurrency: 2,
				grep: /input/,
				hardTimeout: 3500,
				importmap: browserImportmap,
				vfsRoot: '..',
				sources: new Map(),
				reportPath: 'test-report.json',
				onGeneratedFile: path => outputs.push(path),
				log: () => {},
			});
			a.ok(report.success, JSON.stringify(report.testReport));
			a.equalValues(report.testReport.tests.map(t => t.name), ['suite 0', 'suite 1', 'suite 2']);
			a.equalValues(requests.sort(), ['/figure/0', '/figure/1', '/figure/2', '/input/0', '/input/1', '/input/2']);
			a.equalValues(outputs.sort(), files.map((_, i) => `spec/${fixture}-${i}.png`));
			const library = report.coverage?.find(file => file.url.endsWith('/label.js'));
			a.equal(library?.functions.find(fn => fn.functionName === 'label')?.ranges[0]?.count, 3);
			a.ok(!report.coverage?.some(file => file.url.includes('/entry-')));
		} finally {
			server.close();
			server.closeAllConnections();
			await rm(dir, { recursive: true, force: true });
			await Promise.all(outputs.map(path => rm(path, { force: true })));
		}
	});

	for (const concurrency of [1, 2])
		s.test(`worker coverage survives browser concurrency ${concurrency}`, async a => {
			const files = ['service-worker.js', 'service-worker-dependency.js', 'shared-worker.js', 'shared-worker-dependency.js'];
			const report = await run({
				concurrency,
				entryFile: './test-service-worker-fixture.js',
				additionalEntries: ['./test-shared-worker-fixture.js'],
				importmap: browserImportmap,
				expectedCoverageFiles: await expectedCoverage(files),
				vfsRoot: '..',
				sources: new Map(),
				reportPath: 'test-report.json',
				log: () => {},
			});
			a.ok(report.success, JSON.stringify(report.testReport));
			a.equal(report.summary.coverage?.fileTotal, files.length);
			const worker = report.coverage?.find(file => file.url.endsWith('/service-worker.js'));
			a.equal(worker?.functions.find(fn => fn.functionName === 'secondValue')?.ranges[0]?.count, 1);
			for (const coverage of report.coverage ?? [])
				a.ok(coverage.blockCovered > 0, coverage.url);
		});

	s.test('queued figures get their full timeout with coverage enabled', async (a: TestApi) => {
		const dir = await mkdtemp(join(import.meta.dirname, 'figure-queue-'));
		const fixture = basename(dir);
		const figures = [`${fixture}-slow`, `${fixture}-queued`];
		const generatedFiles: string[] = [];
		const server = createServer((_, response) => {
			const pending = new AbortController();
			response.once('close', () => pending.abort());
			void delay(1000, undefined, { signal: pending.signal }).then(() => {
				response.setHeader('content-type', 'image/svg+xml');
				response.end('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
			}, () => undefined);
		});
		try {
			server.listen(0, '127.0.0.1');
			await once(server, 'listening');
			const address = server.address();
			a.assert(address && typeof address !== 'string', 'Expected a TCP address');
			await writeFile(
				join(dir, 'test.js'),
				`import { spec } from '@cxl/spec';
export default spec('figure queue', async s => {
	await s.proxy('/slow-image', 'http://127.0.0.1:${address.port}');
	s.setTimeout(3000);
	s.figure(${JSON.stringify(figures[0])}, '<img alt="" src="/slow-image">');
	s.setTimeout(900);
	s.figure(${JSON.stringify(figures[1])}, '<p>Screenshot</p>');
});`,
			);
			const report = await browserRunner({
				entryFile: `./${fixture}/test.js`,
				importmap: browserImportmap,
				reportPath: 'test-report.json',
				vfsRoot: '..',
				sources: new Map(),
				log: () => {},
				onGeneratedFile: path => generatedFiles.push(path),
			});
			a.assert(
				report.success,
					report.testReport.tests
						.flatMap(test => test.results)
						.concat(report.testReport.results)
						.filter(result => !result.success)
						.map(result => result.failureMessage)
						.join('\n'),
				);
			a.ok(report.summary.coverage, 'Browser coverage report is present');
			a.equalValues(
				report.testReport.tests
					.flatMap(test => test.results)
					.flatMap(result =>
						result.data?.type === 'figure' ? [result.data.name] : [],
					),
				figures,
			);
		} finally {
			const closed = new Promise(resolve => server.close(resolve));
			server.closeAllConnections();
			await Promise.all([
				closed,
				rm(dir, { recursive: true, force: true }),
				...generatedFiles.map(path => rm(path, { force: true })),
			]);
		}
	});

	s.test('independent browser runs do not share the figure queue', async (a: TestApi) => {
		const dir = await mkdtemp(join(import.meta.dirname, 'figure-independent-'));
		const fixture = basename(dir);
		const generatedFiles: string[] = [];
		let startSlow: (() => void) | undefined;
		let startHealthy: (() => void) | undefined;
		let finishSlow: (() => void) | undefined;
		const server = createServer((request, response) => {
			if (request.url === '/healthy') {
				startHealthy = () => { response.end(); };
				startSlow?.();
			} else if (request.url === '/slow') {
				if (startHealthy) response.end();
				else startSlow = () => { response.end(); };
			} else {
				finishSlow = () => { response.end(); };
				startHealthy?.();
			}
		});
		try {
			server.listen(0, '127.0.0.1');
			await once(server, 'listening');
			const address = server.address();
			a.assert(address && typeof address !== 'string', 'Expected a TCP address');
			const runFigure = async (name: 'healthy' | 'slow', timeout: number) => {
				const figure = `${fixture}-${name}`;
				await writeFile(
					join(dir, `${name}.js`),
					`import { spec } from '@cxl/spec';
export default spec('${name} browser', async s => {
	await s.proxy('/fixture', 'http://127.0.0.1:${address.port}');
	await fetch('/fixture/${name}');
	s.setTimeout(${timeout});
	s.figure('${figure}', '<p>Screenshot</p>'${name === 'slow'
						? ", () => { void fetch('/fixture/stall').catch(() => {}); }"
						: ''});
});`,
				);
				return browserRunner({
					entryFile: `./${fixture}/${name}.js`,
					importmap: browserImportmap,
					reportPath: 'test-report.json',
					vfsRoot: '..',
					sources: new Map(),
					log: () => {},
					onGeneratedFile: path => generatedFiles.push(path),
				});
			};
			const [healthy, slow] = await Promise.all([
				runFigure('healthy', 900).finally(() => finishSlow?.()),
				runFigure('slow', 2500),
			]);
			a.ok(finishSlow, 'The other browser had a request in flight');
			a.ok(healthy.success, JSON.stringify(healthy.testReport));
			a.ok(slow.success, JSON.stringify(slow.testReport));
		} finally {
			const closed = new Promise(resolve => server.close(resolve));
			server.closeAllConnections();
			await Promise.all([
				closed,
				rm(dir, { recursive: true, force: true }),
				...generatedFiles.map(path => rm(path, { force: true })),
			]);
		}
	});

	async function stall(a: TestApi, signal: AbortSignal) {
		const dir = await mkdtemp(join(import.meta.dirname, 'figure-stall-'));
		const figures = Array.from({ length: 20 }, (_, i) => `figure-${i}`);
		let requested = false;
		const server = createServer(() => {
			requested = true;
		});
		try {
			server.listen(0, '127.0.0.1');
			await once(server, 'listening');
			const address = server.address();
			a.assert(address && typeof address !== 'string', 'Expected a TCP address');
			await writeFile(
				join(dir, 'test.js'),
				`import { spec } from '@cxl/spec';
export default spec('figure stall', async s => {
	await s.proxy('/stall', 'http://127.0.0.1:${address.port}');
	void fetch('/stall').catch(() => {});
	let initialized = 0;
	s.setTimeout(350);
	const captures = ${JSON.stringify(figures)}.map(name =>
		s.figure(name, '<p>Screenshot</p>', () => { initialized++; }));
	s.afterAll(async () => {
		await Promise.all(captures);
		if (initialized === captures.length) throw new Error('Figures rejected at the reporting cutoff ran setup');
	});
});`,
			);
			const report = await runBrowserFixture(dir, signal);
			a.ok(requested, 'The HTTP request reached the server');
			a.ok(report.summary.coverage, 'Browser coverage report is present');
			a.equal(report.success, false);
			a.ok(!report.testReport.results.length, JSON.stringify(report.testReport.results));
			const failures = report.testReport.tests.map(test =>
				test.results.find(r => !r.success)?.failureMessage,
			);
			const networkDeadline = 'Error: Figure network did not become idle before the runner deadline';
			const firstNetworkDeadline = failures.indexOf(networkDeadline);
			a.ok(firstNetworkDeadline >= 2, 'Multiple figures get their own timeout before the runner deadline');
			a.equalValues(
				failures,
				figures.map((name, i) =>
					i < firstNetworkDeadline ? `Async test "${name}" timed out after 350ms` : networkDeadline,
				),
			);
		} finally {
			const closed = new Promise(resolve => server.close(resolve));
			server.closeAllConnections();
			await Promise.all([closed, rm(dir, { recursive: true, force: true })]);
		}
	}

	async function late(a: TestApi, signal: AbortSignal) {
		const dir = await mkdtemp(join(import.meta.dirname, 'figure-late-stall-'));
		let requested = false;
		const server = createServer(() => {
			requested = true;
		});
		try {
			server.listen(0, '127.0.0.1');
			await once(server, 'listening');
			const address = server.address();
			a.assert(address && typeof address !== 'string', 'Expected a TCP address');
			await writeFile(
				join(dir, 'test.js'),
				`import { spec } from '@cxl/spec';
import { started } from './clock.js';
export default spec('late figure stall', async s => {
	await s.proxy('/stall', 'http://127.0.0.1:${address.port}');
	await new Promise(resolve => setTimeout(resolve, Math.max(0, started + 1500 - Date.now())));
	s.figure('healthy', '<p>Healthy</p>');
	s.figure('stalled', '<img alt="" src="/stall">');
});`,
			);
			const report = await runBrowserFixture(dir, signal, 4500);
			const [healthy, stalled] = report.testReport.tests;
			a.ok(healthy?.results.some(result => result.success && result.data?.type === 'figure'));
			a.ok(requested, 'The stalled figure started its request');
			a.equal(
				stalled?.results.find(result => !result.success)?.failureMessage,
				'Error: Figure network did not become idle before the runner deadline',
			);
		} finally {
			const closed = new Promise(resolve => server.close(resolve));
			server.closeAllConnections();
			await Promise.all([closed, rm(dir, { recursive: true, force: true })]);
		}
	}

	async function recovery(a: TestApi, signal: AbortSignal) {
		const dir = await mkdtemp(join(import.meta.dirname, 'figure-recovery-'));
		let recovered = false;
		let releaseStall: (() => void) | undefined;
		let requested = false;
		const server = createServer((request, response) => {
			if (request.url === '/stall') {
				requested = true;
				if (recovered) response.end();
				else releaseStall = () => { response.end(); };
			} else {
				recovered = true;
				releaseStall?.();
				response.end();
			}
		});
		try {
			server.listen(0, '127.0.0.1');
			await once(server, 'listening');
			const address = server.address();
			a.assert(address && typeof address !== 'string', 'Expected a TCP address');
			await writeFile(
				join(dir, 'test.js'),
				`import { spec } from '@cxl/spec';
import { started } from './clock.js';
export default spec('figure recovery', async s => {
	await s.proxy('/fixture', 'http://127.0.0.1:${address.port}');
	s.setTimeout(250);
	const stalled = s.figure('stalled', '<p>Stalled</p>', () => {
		void fetch('/fixture/stall').catch(() => {});
	});
	s.setTimeout(5000);
	s.test('later', async t => {
		await stalled;
		t.ok((await fetch('/fixture/recover')).ok, 'The stalled response was released');
		await new Promise(resolve => setTimeout(resolve, Math.max(0, started + 3050 - Date.now())));
		t.figure('healthy', '<p>Healthy</p>');
	});
});`,
			);
			const report = await runBrowserFixture(dir, signal);
			const [stalled, later] = report.testReport.tests;
			a.ok(requested, 'The stalled figure started its request');
			a.equal(
				stalled?.results.find(result => !result.success)?.failureMessage,
				'Async test "stalled" timed out after 250ms',
			);
			a.ok(later?.tests[0]?.results.some(result => result.success && result.data?.type === 'figure'),
				'A healthy capture can run after the recovered stall’s cutoff');
		} finally {
			const closed = new Promise(resolve => server.close(resolve));
			server.closeAllConnections();
			await Promise.all([closed, rm(dir, { recursive: true, force: true })]);
		}
	}

	async function font(a: TestApi, signal: AbortSignal) {
		const dir = await mkdtemp(join(import.meta.dirname, 'figure-font-stall-'));
		const worker = `${basename(dir)}.js`;
		const queuedNames = Array.from({ length: 15 }, (_, index) => `queued font ${index}`);
		const workerFile = join(import.meta.dirname, '..', worker);
		try {
			await writeFile(
				workerFile,
				`self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
	if (event.request.destination !== 'font') return;
	const body = new ReadableStream({
		start(controller) { controller.enqueue(new Uint8Array([0x77, 0x4f, 0x46, 0x32])); }
	});
	event.respondWith(new Response(body, { headers: { 'content-type': 'font/woff2' } }));
});`,
			);
			await writeFile(
				join(dir, 'test.js'),
				`import { spec } from '@cxl/spec';
import { started } from './clock.js';
export default spec('font stall', async s => {
	await navigator.serviceWorker.register('/${worker}');
	if (!navigator.serviceWorker.controller)
		await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
	await new Promise(resolve => setTimeout(resolve, Math.max(0, started + 1500 - Date.now())));
	const font = new FontFace('Stalled', 'url(/stall.woff2)');
	document.fonts.add(font);
	void font.load().catch(() => {});
	s.setTimeout(450);
	const capture = s.figure('stalled font', '<p style="font-family: Stalled">Screenshot</p>');
	s.setTimeout(5000);
	for (const name of ${JSON.stringify(queuedNames)}) s.figure(name, '<p>Screenshot</p>');
	s.afterAll(() => capture);
});`,
			);
			const report = await runBrowserFixture(dir, signal, 4500);
			const [stalled, ...queued] = report.testReport.tests;
			a.equal(
				stalled?.results.find(result => !result.success)?.failureMessage,
				'Async test "stalled font" timed out after 450ms',
			);
			a.equalValues(queued.map(test => test.name), queuedNames);
			for (const figure of queued)
				a.equal(
					figure.results.find(result => !result.success)?.failureMessage,
					'Error: Figure fonts did not become ready before the runner deadline',
				);
		} finally {
			await Promise.all([
				rm(dir, { recursive: true, force: true }),
				rm(workerFile, { force: true }),
			]);
		}
	}

	async function pair(first: Promise<void>, second: Promise<void>) {
		const results = await Promise.allSettled([first, second]);
		const errors = results.filter(result => result.status === 'rejected').map(result => result.reason as unknown);
		if (errors.length) throw new AggregateError(errors, errors.join('\n'));
	}

	fixtureTest('stalled figure requests return a timeout report and figures recover after a transient network stall',
		(a, signal) => pair(stall(a, signal), recovery(a, signal)));
	fixtureTest('the first stalled capture near the runner deadline is reported and a stalled font body does not prevent the figure report',
		(a, signal) => pair(late(a, signal), font(a, signal)));

	s.test('service worker module import and replacement', async a => {
		const files = ['service-worker.js', 'service-worker-dependency.js'];
		const expectedCoverageFiles = await expectedCoverage(files);
		const report = await browserRunner({
			entryFile: './test-service-worker-fixture.js',
			importmap: browserImportmap,
			expectedCoverageFiles,
			ignoreCoverage: false,
			mjs: true,
			node: false,
			updateBaselines: false,
			reportPath: 'test-report.json',
			vfsRoot: '..',
			sources: new Map(),
			log: () => {},
		});
		a.ok(report.success);
		a.equal(report.summary.coverage?.fileTotal, 2);
		const worker = report.coverage?.find(file =>
			file.url.endsWith('/service-worker.js'),
		);
		const dependency = report.coverage?.find(file =>
			file.url.endsWith('/service-worker-dependency.js'),
		);
		a.equal(dependency?.functions[0]?.ranges[0]?.count, 2);
		for (const [name, count] of [
			['readVersion', 2],
			['firstValue', 1],
			['secondValue', 1],
		] as const)
			a.equal(
				worker?.functions.find(fn => fn.functionName === name)
					?.ranges[0]?.count,
				count,
				name,
			);
	});

	s.test('shared worker dynamic import', async a => {
		const files = ['shared-worker.js', 'shared-worker-dependency.js'];
		const expectedCoverageFiles = await expectedCoverage(files);
		const report = await browserRunner({
			entryFile: './test-shared-worker-fixture.js',
			importmap: browserImportmap,
			expectedCoverageFiles,
			ignoreCoverage: false,
			mjs: true,
			node: false,
			updateBaselines: false,
			reportPath: 'test-report.json',
			vfsRoot: '..',
			sources: new Map(),
			log: () => {},
		});
		a.ok(report.success);
		a.equal(report.summary.coverage?.fileTotal, 2);
		for (const coverage of report.coverage ?? [])
			a.ok(coverage.blockCovered > 0, coverage.url);
	});

	s.test('browser console output', async a => {
		const dir = await mkdtemp(join(tmpdir(), 'cxl-spec-runner-'));
		try {
			const output: unknown[] = [];
			const options = {
				entryFile: './test-console-fixture.js',
				ignoreCoverage: true,
				vfsRoot: '..',
				importmap: browserImportmap,
				mjs: true,
				node: false,
				updateBaselines: false,
				reportPath: join(dir, 'report.json'),
				documentPath: join(dir, 'report.html'),
				sources: new Map(),
				log: (...messages: unknown[]) => output.push(...messages),
			};
			const report = await run(options);
			a.ok(report.success);
			a.equal(
				output.some(value => String(value).includes('browser console output')),
				false,
			);
			const document = await readFile(join(dir, 'report.html'), 'utf8');
			a.ok(document.includes('<c-page><c-layout'));
			a.ok(document.includes('Specification: console fixture'));
			const verboseOutput: unknown[] = [];
			const verboseReport = await run({
				...options,
				verbose: true,
				log: (...messages: unknown[]) => verboseOutput.push(...messages),
			});
			a.ok(verboseReport.success);
			a.equal(
				verboseOutput.some(value =>
					String(value).includes('browser console output'),
				),
				true,
			);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	s.test('symlinked Node suite coverage', async a => {
		const root = await mkdtemp(join(tmpdir(), 'cxl-linked-'));
		const dir = join(root, 'suite');
		const link = join(root, 'link');

		async function collect(path: string, flags: string[] = []) {
			const reportPath = path + '.json';
			const { code, stderr } = await runFailingCli([
				join(path, 'test.mjs'), '--node', '--reportPath', reportPath,
				'--documentPath', path + '.html',
			], flags);
			a.ok(code === undefined, stderr);
			const report: Report = JSON.parse(await readFile(reportPath, 'utf8'));
			a.ok(report.success);
			a.ok(report.summary.testTotal > 0);
			a.equalValues(report.coverage?.map(file => file.url), ['lib.mjs']);
			const totals = report.summary.coverage;
			a.ok(totals && totals.functionTotal > 0 && totals.functionCovered > 0 && totals.functionCoveragePct < 100);
			a.ok(totals && totals.blockCovered > 0 && totals.blockTotal > 0);
			return report.summary;
		}

		try {
			await mkdir(dir);
			await symlink(dir, link, 'junction');
			await writeFile(join(root, 'outside.mjs'), 'export const outside = true;');
			await writeFile(join(dir, 'lib.mjs'),
				'export function used() { return 1; } export function unused() { return 2; }');
			await writeFile(join(dir, 'test.mjs'), `import { spec } from ${JSON.stringify(import.meta.resolve('@cxl/spec'))};
import { used } from './lib.mjs';
import ${JSON.stringify(pathToFileURL(join(root, 'outside.mjs')).href)};
export default spec('linked', s => s.test('used', t => t.equal(used(), 1)));`);
			const direct = await collect(dir);
			a.equalValues(await collect(link), direct);

			const nested = join(dir, 'node_modules', 'self');
			await mkdir(join(dir, 'node_modules'));
			await symlink(dir, nested, 'junction');
			a.equalValues(await collect(nested, ['--preserve-symlinks']), direct);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	s.test('node coverage paths', async a => {
		const root = await mkdtemp(join(tmpdir(), 'cxl-coverage-'));
		const specUrl = import.meta.resolve('@cxl/spec');

		async function check(dir: string, name = 'calc.js') {
			const suite = join(root, dir);
			const entryFile = join(suite, 'suite.mjs');
			await mkdir(suite);
			await mkdir(suite + '-other');
			await writeFile(join(suite + '-other', 'outside.js'), 'export const outside = true;');
			await writeFile(join(suite, name),
				'export function used() { return 1; } export function unused() { return 2; }');
			await writeFile(entryFile, `import { spec } from ${JSON.stringify(specUrl)};
import { used } from './${name}';
import '../${dir}-other/outside.js';
export default spec('fixture', s => s.test('used', a => a.equal(used(), 1)));`);
			const report = await run({
				node: true,
				entryFile,
				reportPath: join(suite, 'report.json'),
				sources: new Map(),
				log: console.log.bind(console),
			});
			a.equal(report.success, true);
			a.equalValues(report.coverage?.map(file => file.url), [name]);
			const unused = report.coverage?.[0]?.functionReports.find(fn => fn.functionName === 'unused');
			a.equal(unused?.covered, false);
			return report.summary.coverage;
		}

		try {
			const plain = await check('demo');
			a.ok(plain && plain.functionCoveragePct < 100 && plain.blockCoveragePct < 100);
			a.equalValues(await check('demo space'), plain);
			await check('named', 'calc file.js');
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	s.test('node console output', async a => {
		const dir = await mkdtemp(join(tmpdir(), 'cxl-spec-runner-'));
		try {
			const fixturePath = join(dir, 'console-fixture.mjs');
			const specUrl = import.meta.resolve('@cxl/spec');
			await writeFile(
				fixturePath,
				`import { execFileSync } from 'node:child_process';
import { spec } from ${JSON.stringify(specUrl)};
console.log('node console output');
try {
	execFileSync(process.execPath, ['--eval', 'process.stderr.write("node child stderr\\\\n"); process.exit(1)']);
} catch {}
export default spec('console fixture', s => s.test('passes', a => a.ok(true)));`,
			);
			const args = [
				fixturePath,
				'--node',
				'--ignoreCoverage',
				'--reportPath',
				join(dir, 'report.json'),
			];
			const output = await runFailingCli(args);
			a.equal(output.stdout.includes('node console output'), false);
			a.equal(output.stderr.includes('node child stderr'), false);
			const verbose = await runFailingCli([...args, '--verbose']);
			a.equal(verbose.stdout.includes('node console output'), true);
			a.equal(verbose.stderr.includes('node child stderr'), true);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	s.test('node concurrency bounds nested test branches', async a => {
		const dir = await mkdtemp(join(tmpdir(), 'cxl-spec-runner-'));
		try {
			const fixturePath = join(dir, 'test.mjs');
			const reportPath = join(dir, 'report.json');
			const specUrl = import.meta.resolve('@cxl/spec');
			await writeFile(
				join(dir, 'leaf.mjs'),
				`export let active = 0, peak = 0;
export async function leaf(a) {
	peak = Math.max(peak, ++active);
	a.afterAll(async () => {
		await new Promise(resolve => setImmediate(resolve));
		active--;
	});
	await new Promise(resolve => setImmediate(resolve));
	a.ok(true);
}`,
			);
			await writeFile(
				fixturePath,
				`import { spec } from ${JSON.stringify(specUrl)};
import { active, peak, leaf } from './leaf.mjs';
function register(s, depth) {
	if (depth === 0) {
		for (let i = 0; i < 12; i++) s.test(String(i), leaf);
		return;
	}
	s.test('quick', a => a.ok(true));
	s.test('group', s => register(s, depth - 1));
}
export default spec('concurrency fixture', s => {
	s.afterAll(() => {
		s.equal(active, 0, 'all cleanup completed');
		s.equal(peak, 6, 'peak test concurrency');
	});
	register(s, 4);
});`,
			);
			const { stdout, stderr } = await runFailingCli([
				fixturePath,
				'--node',
				'--reportPath',
				reportPath,
				'--documentPath',
				join(dir, 'report.html'),
			]);
			const report: Report = JSON.parse(await readFile(reportPath, 'utf8'));
			a.equal(report.success, true, stdout + stderr);
			a.equal(report.summary.testTotal, 21);
			let group = report.testReport;
			for (let depth = 0; depth < 4; depth++) {
				a.equalValues(
					group.tests.map(test => test.name),
					['quick', 'group'],
				);
				group = group.tests[1] ?? group;
			}
			a.equalValues(
				group.tests.map(test => test.name),
				Array.from({ length: 12 }, (_, i) => String(i)),
			);
			a.ok(
				report.coverage?.some(
					file => file.url === 'leaf.mjs' && file.blockCovered > 0,
				),
			);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	s.test('node concurrency retains managed service slots through cleanup', async a => {
		const dir = await mkdtemp(join(import.meta.dirname, 'managed-concurrency-'));
		try {
			const fixturePath = join(dir, 'test.mjs');
			const reportPath = join(dir, 'report.json');
			const specUrl = import.meta.resolve('@cxl/spec');
			const servicePath = join(dir, 'service.mjs');
			await writeFile(
				servicePath,
				`import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
const marker = process.argv[2];
const parent = Number(process.argv[3]);
process.on('SIGTERM', () => setTimeout(() => {
	unlinkSync(marker);
	process.exit(0);
}, 25));
const watchdog = setInterval(() => {
	try { process.kill(parent, 0); }
	catch { process.exit(0); }
	if (existsSync(marker + '.crash')) {
		clearInterval(watchdog);
		unlinkSync(marker);
		process.stderr.write('managed service crash output', () => process.exit(7));
	}
}, 50);
writeFileSync(marker + '.pid', String(process.pid));
writeFileSync(marker, '');`,
			);
			await writeFile(
				fixturePath,
				`import { spec } from ${JSON.stringify(specUrl)};
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
const dir = ${JSON.stringify(dir)};
const live = () => readdirSync(dir).filter(file => file.endsWith('.live')).length;
function running(pid) {
	try { process.kill(pid, 0); return true; }
	catch (error) {
		if (error.code !== 'ESRCH') throw error;
		return false;
	}
}
let peak = 0, finished = 0, firstWave = 0;
let start;
const started = new Promise(resolve => { start = resolve; });
export default spec('managed concurrency fixture', s => {
	s.afterAll(() => {
		s.equal(finished, 24, 'all descendants ran');
		s.equal(peak, 6, 'peak live services');
		s.equal(live(), 0, 'all services stopped before suite teardown');
	});
	for (let i = 0; i < 12; i++) s.test('service ' + i, async g => {
		if (i < 2) g.afterAll(() => { throw new Error('managed owner cleanup failed'); });
		const marker = dir + '/' + i + '.live';
		peak = Math.max(peak, live() + 1);
		await g.proxy('/managed/' + i, {
			target: 'http://127.0.0.1:1',
			command: process.execPath,
			args: [${JSON.stringify(servicePath)}, marker, String(process.pid)],
		});
		while (!existsSync(marker)) await delay(10);
		peak = Math.max(peak, live());
		if (i < 6 && ++firstWave === 6) start();
		g.test('nested group', n => {
			n.test('work', async a => {
				await started;
				await delay(200);
				finished++;
				a.ok(existsSync(marker), 'owner service is still live');
			});
			n.test('other work', a => {
				finished++;
				a.ok(existsSync(marker), 'owner service is still live');
				if (i === 1) throw new Error('managed descendant failed');
			});
			if (i === 1) n.afterAll(async () => {
				const pid = Number(readFileSync(marker + '.pid', 'utf8'));
				writeFileSync(marker + '.crash', '');
				while (running(pid)) await delay(10);
			});
		});
	});
});`,
			);
			const { stdout, stderr } = await runFailingCli(
				[
					fixturePath,
					'--node',
					'--ignoreCoverage',
					'--reportPath',
					reportPath,
					'--documentPath',
					join(dir, 'report.html'),
				],
				[],
				undefined,
				4000,
			);
			const report: Report = JSON.parse(await readFile(reportPath, 'utf8'));
			a.equal(report.summary.testTotal, 49);
			a.equal(report.summary.failureCount, 4, stdout + stderr);
			a.ok(
				report.testReport.tests[0]?.results.some(
					result => result.failureMessage === 'managed owner cleanup failed',
				),
			);
			const crashed = report.testReport.tests[1];
			a.ok(
				crashed?.results.some(
					result => result.failureMessage === 'managed owner cleanup failed',
				),
			);
			a.ok(
				crashed?.results.some(
					result =>
						result.failureMessage.includes(
							'Proxy service exited unexpectedly (code 7)',
						) &&
						result.failureMessage.includes('managed service crash output'),
				),
			);
			a.ok(
				crashed?.tests[0]?.tests[1]?.results.some(
					result => result.failureMessage === 'managed descendant failed',
				),
			);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	s.test('node concurrency waits for cleanup after a hook rejects', async a => {
		const dir = await mkdtemp(join(tmpdir(), 'cxl-spec-runner-'));
		try {
			const fixturePath = join(dir, 'test.mjs');
			const reportPath = join(dir, 'report.json');
			const specUrl = import.meta.resolve('@cxl/spec');
			await writeFile(
				fixturePath,
				`import { spec } from ${JSON.stringify(specUrl)};
let active = 0;
export default spec('cleanup fixture', s => {
	for (let i = 0; i < 6; i++) s.test('cleanup ' + i, a => {
		active++;
		a.afterAll(async () => { throw new Error('cleanup hook failed'); });
		a.afterAll(async () => {
			await new Promise(resolve => setImmediate(resolve));
			active--;
		});
		a.ok(true);
	});
	s.test('queued', a => a.ok(active < 6, 'a cleanup must finish before reusing its slot'));
	s.afterAll(() => s.equal(active, 0, 'all started cleanup completed'));
});`,
			);
			const { stdout, stderr } = await runFailingCli([
				fixturePath,
				'--node',
				'--ignoreCoverage',
				'--reportPath',
				reportPath,
				'--documentPath',
				join(dir, 'report.html'),
			]);
			const report: Report = JSON.parse(await readFile(reportPath, 'utf8'));
			a.equal(report.summary.testTotal, 8);
			a.equal(report.summary.failureCount, 6, stdout + stderr);
			for (const test of report.testReport.tests.slice(0, 6))
				a.ok(
					test.results.some(r => r.failureMessage === 'cleanup hook failed'),
				);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	s.test('hard timeout stops execution', async a => {
		const dir = await mkdtemp(join(tmpdir(), 'cxl-spec-runner-'));
		try {
			const fixturePath = join(dir, 'hanging-fixture.mjs');
			await writeFile(
				fixturePath,
				`setInterval(() => undefined, 1000);
await new Promise(() => {});`,
			);
			const runnerUrl = new URL('./runner.js', import.meta.url).href;
			const importMapUrl = new URL('./importmap.js', import.meta.url).href;
			const result = await runFailingNode(`
const { registerImportMap } = await import(${JSON.stringify(importMapUrl)});
registerImportMap({ imports: { '@cxl/program': '../program/index.js' } }, ${JSON.stringify(import.meta.dirname)});
const { run } = await import(${JSON.stringify(runnerUrl)});
await run({
	node: true,
	entryFile: ${JSON.stringify(fixturePath)},
	ignoreCoverage: true,
	updateBaselines: false,
	mjs: true,
	reportPath: 'test-report.json',
	hardTimeout: 10,
	sources: new Map(),
	log: () => undefined,
});`);
			a.equal(result.killed, false);
			a.ok(
				result.stderr.includes(
					'Spec runner timed out after 0.01 seconds',
				),
				result.stderr,
			);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	for (const delimiter of process.platform === 'win32' ? ['#'] : ['#', '?'])
		s.test('Node CLI literal ' + delimiter + ' entry', async a => {
			const dir = await mkdtemp(join(import.meta.dirname, 'node-cli-'));
			const prefix = 'passing suite.js';
			const entry = prefix + delimiter + 'literal.js';
			const marker = join(dir, 'prefix-loaded');
			try {
				await writeFile(join(dir, prefix), `import { spec } from '@cxl/spec';
import { writeFileSync } from 'node:fs';
writeFileSync('prefix-loaded', '');
export default spec('prefix', s => s.ok(true));`);
				for (const flags of [[], ['--ignoreCoverage']]) {
					const cli = () => runFailingCli(
						['--node', ...flags, entry], [], process.env, 5000, dir,
					);
					const missing = await cli();
					a.equal(missing.code, 1);
					a.ok(missing.stderr.includes('Cannot find module'), missing.stderr);
					a.equal(existsSync(marker), false);

					await writeFile(join(dir, entry), `import { spec } from '@cxl/spec';
export default spec('literal', s => s.ok(false, 'literal failure'));`);
					const failed = await cli();
					a.equal(failed.code, 1, failed.stderr);
					const report: Report = JSON.parse(await readFile(join(dir, 'test-report.json'), 'utf8'));
					a.equal(report.summary.failureCount, 1);
					a.equal(report.testReport.name, 'literal');
					a.equal(existsSync(marker), false);
					await rm(join(dir, entry));
					await rm(join(dir, 'test-report.json'));
				}
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		});

	const reportFixture = `import { writeFileSync } from 'node:fs';
writeFileSync('loaded', 'yes');
import { spec } from '@cxl/spec';
export default spec('passing', s => s.ok(true));`;

	for (const aliases of [false, true])
		s.test(aliases ? 'CLI report collisions via symlinks' : 'CLI report collisions', async a => {
			const dir = await mkdtemp(join(import.meta.dirname, 'report-cli-'));
			const files = new Map([
				['test.js', reportFixture],
				['second.js', reportFixture],
				['existing', 'previous report'],
			]);
			try {
				for (const [file, content] of files)
					await writeFile(join(dir, file), content);

				const links = new Map<string, string>(aliases ? [
					['test-report.json', 'test.js'],
					['second-link', 'second.js'],
					['alias', '.'],
					['pending', 'alias/new'],
				] : []);
				for (const [name, target] of links)
					await symlink(target, join(dir, name));

				const cases = aliases ? [
					[['--node'], '--reportPath', 'entry', 'test.js'],
					[['--node', '--reportPath', 'other', '--documentPath', 'alias/test.js'], '--documentPath', 'entry', 'test.js'],
					[['test.js', 'second.js', '--reportPath', 'other', '--documentPath', 'second-link'], '--documentPath', 'entry', 'second.js'],
					[['--node', '--reportPath', 'new', '--documentPath', 'alias/new'], '--reportPath', '--documentPath', 'new'],
					[['--node', '--reportPath', 'new', '--documentPath', 'pending'], '--reportPath', '--documentPath', 'new'],
					[['--node', '--reportPath', 'spec/out', '--documentPath', 'alias/spec/out'], '--reportPath', '--documentPath', 'spec/out'],
				] as const : [
					[['--node', '--reportPath', './test.js'], '--reportPath', 'entry', 'test.js'],
					[['--node', '--documentPath', 'test.js'], '--documentPath', 'entry', 'test.js'],
					[['test.js', 'second.js', '--documentPath', './second.js'], '--documentPath', 'entry', 'second.js'],
					[['test-report.json'], '--reportPath', 'entry', 'test-report.json'],
					[['--node', '--reportPath', './existing', '--documentPath', join(dir, 'existing')], '--reportPath', '--documentPath', 'existing'],
					[['--reportPath', 'sub/../test-report.html'], '--reportPath', '--documentPath', 'test-report.html'],
				] as const;
				for (const [args, option, conflict, file] of cases) {
					const { code, stderr } = await runFailingCli(
						[...args, '--ignoreCoverage'], [], process.env, 5000, dir,
					);
					a.equal(code, 1, stderr);
					for (const part of [option, conflict, join(dir, file)])
						a.ok(stderr.includes(part), stderr);
					a.equal((await readdir(dir)).length, files.size + links.size);
					for (const [name, target] of links)
						a.equal(await readlink(join(dir, name)), target);
					for (const [name, content] of files)
						a.equal(await readFile(join(dir, name), 'utf8'), content);
				}

				if (aliases) {
					await writeFile(join(dir, 'new'), 'old');
					const { code, stderr } = await runFailingCli(
						['--node', '--ignoreCoverage', '--reportPath', 'alias/new', '--documentPath', 'alias/existing'],
						[], process.env, 5000, dir,
					);
					a.equal(code, undefined, stderr);
					a.equal(await readFile(join(dir, 'loaded'), 'utf8'), 'yes');
					const report: Report = JSON.parse(await readFile(join(dir, 'new'), 'utf8'));
					a.ok(report.success);
					a.ok((await readFile(join(dir, 'existing'), 'utf8')).startsWith('<!doctype html>'));
				}
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		});

	s.test('CLI report collisions via hard links', async a => {
		const dir = await mkdtemp(join(import.meta.dirname, 'report-cli-'));
		const path = (file: string) => join(dir, file);
		const cli = (...args: string[]) => runFailingCli(
			['--node', '--ignoreCoverage', ...args], [], process.env, 5000, dir,
		);
		try {
			const originals = ['test.js', 'second.js', 'existing'];
			for (const file of originals) await writeFile(path(file), reportFixture);
			await link(path('test.js'), path('test-report.json'));
			await link(path('second.js'), path('second-link'));
			await link(path('existing'), path('other'));
			const before = (await readdir(dir)).sort();
			for (const [args, option, conflict, file] of [
				[[], '--reportPath', 'entry', 'test.js'],
				[['--reportPath', 'new', '--documentPath', 'test-report.json'], '--documentPath', 'entry', 'test.js'],
				[['test.js', 'second.js', '--reportPath', 'second-link'], '--reportPath', 'entry', 'second.js'],
				[['test.js', 'second.js', '--reportPath', 'new', '--documentPath', 'second-link'], '--documentPath', 'entry', 'second.js'],
				[['--reportPath', 'existing', '--documentPath', 'other'], '--reportPath', '--documentPath', 'existing'],
			] as const) {
				const { code, stderr } = await cli(...args);
				a.equal(code, 1, stderr);
				for (const part of [option, conflict, path(file)])
					a.ok(stderr.includes(part), stderr);
				a.equal((await readdir(dir)).sort().join(), before.join());
				for (const file of before)
					a.equal(await readFile(path(file), 'utf8'), reportFixture);
			}
			const { code, stderr } = await cli('--reportPath', 'existing', '--documentPath', 'fresh');
			a.equal(code, undefined, stderr);
			const report: Report = JSON.parse(await readFile(path('existing'), 'utf8'));
			a.ok(report.success);
			a.ok((await readFile(path('fresh'), 'utf8')).startsWith('<!doctype html>'));
			a.equal(await readFile(path('test.js'), 'utf8'), reportFixture);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	s.test('Node CLI entries', async a => {
		const dir = await mkdtemp(join(import.meta.dirname, 'node-cli-'));
		const cli = (...args: string[]) => runFailingCli(
			['--node', '--ignoreCoverage', ...args], [], process.env, 5000, dir,
		);
		const marker = join(dir, 'loaded');
		try {
			for (const file of ['passing.js', 'test.js'])
				await writeFile(join(dir, file), `import { spec } from '@cxl/spec';
import { writeFileSync } from 'node:fs';
writeFileSync('loaded', '${file}');
export default spec('passing', s => s.ok(true));`);

			for (const args of [
				['passing.js', 'missing.js'],
				['--concurrency', '2', 'passing.js'],
			]) {
				const { code, stderr } = await cli(...args);
				a.equal(code, 1);
				a.ok(stderr.includes('Multiple entries and --concurrency require the browser runner.'), stderr);
				a.equal(existsSync(marker), false);
				a.equal(existsSync(join(dir, 'test-report.json')), false);
				a.equal(existsSync(join(dir, 'test-report.html')), false);
			}

			const json = join(dir, 'test-report.json');
			const html = join(dir, 'test-report.html');
			for (const args of [['passing.js'], []]) {
				await writeFile(json, 'old');
				await writeFile(html, 'old');
				const { code, stderr } = await cli(...args);
				a.equal(code, undefined, stderr);
				a.equal(await readFile(marker, 'utf8'), args[0] ?? 'test.js');
				const report: Report = JSON.parse(await readFile(json, 'utf8'));
				a.ok(report.success);
				a.ok((await readFile(html, 'utf8')).startsWith('<!doctype html>'));
			}
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	s.test('failure pagination', async a => {
		const dir = await mkdtemp(join(tmpdir(), 'cxl-spec-runner-'));
		try {
			const fixturePath = join(dir, 'failure-fixture.mjs');
			const marker = join(dir, 'loaded');
			const specUrl = import.meta.resolve('@cxl/spec');
			await writeFile(
				fixturePath,
				`import { spec } from ${JSON.stringify(specUrl)};
import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(marker)}, '');
export default spec('failure fixture', s => {
	const count = process.env.FIVE_FAILURES === '1' ? 5 : 7;
	for (let i = 1; i <= count; i++) s.test(\`case \${i}\`, a => a.ok(false, \`failure \${i}\`));
});`,
			);
			const args = [
				fixturePath,
				'--node',
				'--ignoreCoverage',
				'--reportPath',
				join(dir, 'report.json'),
				'--documentPath',
				join(dir, 'report.html'),
			];
			for (const page of [
				['--failurePage', '2.9'],
				['--failurePage=2oops'],
				['--failurePage', '0'],
				['--failurePage'],
			]) {
				const { code, stderr } = await runFailingCli([...args, ...page]);
				a.equal(code, 1);
				a.ok(
					stderr.includes('--failurePage must be a positive integer.'),
					stderr,
				);
				a.equal(existsSync(marker), false);
				a.equal(existsSync(join(dir, 'report.json')), false);
				a.equal(existsSync(join(dir, 'report.html')), false);
			}

			const firstPage = await runFailingCli(args);
			a.ok(firstPage.stderr.includes('tests: failed (7)'));
			a.ok(firstPage.stderr.includes('case 1: failure 1'));
			a.ok(firstPage.stderr.includes('case 5: failure 5'));
			a.equal(firstPage.stderr.includes('failure 6'), false);
			a.ok(
				firstPage.stderr.includes(
					'Showing failures 1–5 of 7. Use --failurePage 2 or --allFailures.',
				),
			);

			for (const page of [['--failurePage', '2'], ['--failurePage=2']]) {
				const { stderr } = await runFailingCli([...args, ...page]);
				a.equal(stderr.includes('failure 5'), false);
				a.ok(stderr.includes('case 6: failure 6'), stderr);
				a.ok(stderr.includes('case 7: failure 7'), stderr);
				a.ok(stderr.includes('Showing failures 6–7 of 7.'), stderr);
			}

			const allFailures = await runFailingCli([...args, '--allFailures']);
			a.ok(allFailures.stderr.includes('failure 1'), allFailures.stderr);
			a.ok(allFailures.stderr.includes('failure 7'), allFailures.stderr);
			a.equal(allFailures.stderr.includes('Showing failures'), false);

			const fiveFailures = await runFailingCli(args, [], {
				...process.env,
				FIVE_FAILURES: '1',
			});
			a.ok(fiveFailures.stderr.includes('failure 5'));
			a.equal(fiveFailures.stderr.includes('Showing failures'), false);

			const verbose = await runFailingCli([...args, '--verbose']);
			a.equal(verbose.stderr.includes('failure 6'), false);
			a.ok(verbose.stderr.includes('Showing failures 1–5 of 7.'));
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	s.test('static specification document', a => {
		const document = renderSpecificationDocument({
			name: 'Payments <script>',
			results: [],
			tests: [
				{
					name: 'Card checkout',
					level: 1,
					results: [],
					tests: [
						{
							name: 'A customer can pay securely.',
							level: 0,
							results: [
								{
									success: true,
									message: 'Payment accepted',
									failureMessage: 'Payment rejected',
								},
							],
							tests: [],
							only: [],
							runTime: 0,
							timeout: 1000,
						},
					],
					only: [],
					runTime: 0,
					timeout: 1000,
				},
				{
					name: 'Receipt',
					results: [
						{
							success: false,
							failureMessage: 'Screenshot <changed>',
							data: {
								type: 'figure',
								name: 'receipt',
								html: '<button>Pay</button>',
								domId: 'receipt',
								actual: 'actual.png',
								baseline: 'baseline.png',
							},
						},
					],
					tests: [],
					only: [],
					runTime: 0,
					timeout: 1000,
				},
			],
			only: [],
			runTime: 0,
			timeout: 1000,
		});

		a.ok(document.startsWith('<!doctype html>'));
		a.ok(document.includes('<c-page><c-layout type="block" center'));
		a.ok(document.includes(specificationCss));
		a.ok(document.includes('margin: 0 auto'));
		a.ok(
			document.includes(
				'<p class="specification-kicker">Specification</p><h1>Payments &lt;script&gt;</h1>',
			),
		);
		a.equal(document.includes('<h2>Payments &lt;script&gt;</h2>'), false);
		a.ok(document.includes('<h2>Card checkout</h2>'));
		a.ok(
			document.includes(
				'<p class="specification-prose">A customer can pay securely.</p>',
			),
		);
		a.ok(document.includes('Screenshot &lt;changed&gt;'));
		a.ok(document.includes('src="actual.png"'));
		a.ok(document.includes('src="baseline.png"'));
		a.equal(document.includes('<script>'), false);
		a.ok(document.includes('Payments &lt;script&gt;'));
	});

	s.test('skipped specifications do not report missing assertions', a => {
		const skipped = renderSpecificationDocument({
			name: 'Skipped',
			results: [],
			tests: [],
			only: [],
			runTime: 0,
			timeout: 1000,
			skipped: true,
		});
		const empty = renderSpecificationDocument({
			name: 'Empty',
			results: [],
			tests: [],
			only: [],
			runTime: 0,
			timeout: 1000,
		});

		a.equal(skipped.includes('No assertions found'), false);
		a.ok(skipped.includes('No tests matched'));
		a.ok(skipped.includes('0 requirements · 1 failure'));
		a.ok(empty.includes('No assertions found'));
	});

	s.test('an empty filtered run fails', async a => {
		const report = await generateReport({
			name: 'Filtered',
			results: [],
			tests: [],
			only: [],
			runTime: 0,
			timeout: 1000,
			skipped: true,
		});

		a.equal(report.success, false);
		a.equal(report.summary.testTotal, 0);
		a.equal(report.summary.failureCount, 1);
		a.equal(report.testReport.results[0]?.failureMessage, 'No tests matched');
	});

	s.test('browser-runner', it => {
		it.should('time out delayed coverage startup', async a => {
			const setupDeadline = AbortSignal.timeout(2000);
			const browser = await puppeteer.launch({
				headless: 'shell',
				args: ['--no-sandbox'],
				timeout: 2000,
				protocolTimeout: 2000,
				signal: AbortSignal.timeout(4500),
			});
			let socket: WebSocket | undefined;
			let connection: puppeteer.Browser | undefined;
			const delayedCommand = new AbortController();
			let profilerEnableHeld = false;
			try {
				setupDeadline.throwIfAborted();
				const ws = (socket = new WebSocket(browser.wsEndpoint()));
				const closeDuringSetup = () => ws.close();
				setupDeadline.addEventListener('abort', closeDuringSetup, {
					once: true,
				});
				await new Promise<void>((resolve, reject) => {
					setupDeadline.addEventListener(
						'abort',
						() => reject(setupDeadline.reason),
						{ once: true },
					);
					ws.addEventListener('open', () => resolve(), { once: true });
					ws.addEventListener(
						'error',
						event =>
							reject(new Error('CDP WebSocket failed to open', { cause: event })),
						{ once: true },
					);
				});
				const transport: ConnectionTransport = {
					send(message) {
						const { method } = JSON.parse(message) as { method: string };
						if (method === 'Profiler.enable') {
							profilerEnableHeld = true;
							void delay(3000, undefined, { signal: delayedCommand.signal })
								.then(() => {
									profilerEnableHeld = false;
									ws.send(message);
								})
								.catch(() => ws.close());
						} else ws.send(message);
					},
					close: () => ws.close(),
				};
				ws.addEventListener('message', ({ data }) => {
					if (typeof data === 'string') transport.onmessage?.(data);
				});
				ws.addEventListener('close', () => transport.onclose?.(), { once: true });
				connection = await puppeteer.connect({
					transport,
					protocolTimeout: 4000,
				});
				const page = await connection.newPage();
				const session = await page.createCDPSession();
				setupDeadline.throwIfAborted();
				setupDeadline.removeEventListener('abort', closeDuringSetup);
				let error: unknown;
				try {
					await startCoverage(session);
				} catch (cause) {
					error = cause;
				}
				a.ok(
					error instanceof puppeteer.ProtocolError &&
						error.message.includes('Profiler.enable timed out'),
					`Expected Profiler.enable to time out, got ${String(error)}`,
				);
				a.ok(
					profilerEnableHeld,
					'Profiler.enable must time out before it is forwarded',
				);
			} finally {
				delayedCommand.abort();
				try {
					if (connection) await connection.disconnect();
					else socket?.close();
				} finally {
					await browser.close();
				}
			}
		});

		it.should('handle coverage startup failure', async a => {
			const calls: [string, number | undefined][] = [];
			const failure = new Error('startup failed');
			const session = {
				send(
					method: string,
					_params?: unknown,
					options?: { timeout: number },
				) {
					calls.push([method, options?.timeout]);
					return method === 'Profiler.startPreciseCoverage'
						? Promise.reject(failure)
						: Promise.resolve({});
				},
			} as unknown as CDPSession;
			let error: unknown;
			try {
				await startCoverage(session);
			} catch (cause) {
				error = cause;
			}
			a.equal(error, failure);
			a.equalValues(calls, [
				['Profiler.enable', 2000],
				['Profiler.startPreciseCoverage', 2000],
				['Profiler.disable', undefined],
			]);
		});

		it.should('clean up when coverage collection fails', async a => {
			const calls: string[] = [];
			const failure = new Error('collection failed');
			const session = {
				send(method: string) {
					calls.push(method);
					return method === 'Profiler.takePreciseCoverage'
						? Promise.reject(failure)
						: Promise.resolve({});
				},
			} as unknown as CDPSession;
			let error: unknown;
			try {
				await collectCoverage(session);
			} catch (cause) {
				error = cause;
			}
			a.equal(error, failure);
			a.equalValues(calls, [
				'Profiler.takePreciseCoverage',
				'Profiler.stopPreciseCoverage',
				'Profiler.disable',
			]);
		});
	});

	s.test('proxy manager', it => {
		for (const keepStderrOpen of [false, true])
			it.should(
				keepStderrOpen
					? 'bound crash report cleanup when a pipe stays open'
					: 'include output delivered between child exit and close',
				async a => {
					const manager = new ProxyManager(() => undefined);
					const args = [
						'--eval',
						'process.stdout.write("last stdout"); process.stderr.write("last stderr"); process.exitCode = 7;',
					];
					const { registration, child, stdout, stderr } =
						registerCrashingService(manager, args);
					const hold = () => undefined;
					stderr.on('readable', hold);
					if (!keepStderrOpen) stdout.on('readable', hold);
					const watchdog = AbortSignal.timeout(2500);
					const unblock = () => stderr.destroy();
					watchdog.addEventListener('abort', unblock, { once: true });
					try {
						await Promise.all([
							registration,
							once(child, 'exit', { signal: watchdog }),
							...(keepStderrOpen
								? [once(stdout, 'end', { signal: watchdog })]
								: []),
						]);
						const releasing = manager.release(1);
						a.equal(manager.find('/api'), undefined);
						if (!keepStderrOpen) {
							await nextTurn();
							stdout.off('readable', hold).resume();
							stderr.off('readable', hold).resume();
						}
						const result = await releasing;
						a.equal(watchdog.aborted, false);
						a.equal(result.success, false);
						a.ok(
							result.failureMessage.includes(
								'Proxy service exited unexpectedly (code 7)',
							),
							result.failureMessage,
						);
						a.ok(
							result.failureMessage.includes(
								`command: ${JSON.stringify([process.execPath, ...args])}`,
							),
						);
						a.ok(result.failureMessage.includes('stdout:\nlast stdout'));
						if (keepStderrOpen) a.equal(stderr.destroyed, true);
						else a.ok(result.failureMessage.includes('stderr:\nlast stderr'));
					} finally {
						watchdog.removeEventListener('abort', unblock);
						stdout.off('readable', hold).destroy();
						stderr.off('readable', hold).destroy();
						await manager.close();
					}
				},
			);

		it.should('register and release routes', async a => {
			const manager = new ProxyManager(() => undefined);
			const result = await manager.register({
				type: 'proxy',
				route: '/api',
				target: 'http://127.0.0.1:8123',
				ownerId: 1,
				registrationId: 1,
			});
			a.equal(result.success, true);
			a.equalValues(manager.find('/api/clang'), [
				'/api',
				'http://127.0.0.1:8123',
			]);
			await manager.register({
				type: 'proxy',
				route: '/api/clang',
				target: 'http://127.0.0.1:8124',
				ownerId: 1,
				registrationId: 2,
			});
			a.equalValues(manager.find('/api/clang/parse'), [
				'/api/clang',
				'http://127.0.0.1:8124',
			]);
			await manager.release(1);
			a.equalValues(manager.find('/api/clang'), [
				'/api/clang',
				'http://127.0.0.1:8124',
			]);
			await manager.release(2);
			a.equal(manager.find('/api/clang'), undefined);
		});

		it.should('start and stop managed services', async a => {
			const manager = new ProxyManager(() => undefined);
			const result = await manager.register({
				type: 'proxyService',
				route: '/api',
				server: {
					target: 'http://127.0.0.1:8123',
					command: process.execPath,
					args: ['--eval', 'setInterval(() => undefined, 1000)'],
				},
				ownerId: 1,
				registrationId: 1,
			});
			a.equal(result.success, true);
			a.equalValues(manager.find('/api/clang'), [
				'/api',
				'http://127.0.0.1:8123',
			]);
			a.equal((await manager.release(1)).success, true);
			a.equal(manager.find('/api/clang'), undefined);
		});

		it.should('report spawn failures', async a => {
			const manager = new ProxyManager(() => undefined);
			const command = join(tmpdir(), 'missing-cxl-proxy-command');
			const result = await manager.register({
				type: 'proxyService',
				route: '/api',
				server: {
					target: 'http://127.0.0.1:8123',
					command,
				},
				ownerId: 1,
				registrationId: 1,
			});
			a.equal(result.success, false);
			a.ok(result.failureMessage.includes(command));
			a.equal(manager.find('/api'), undefined);
		});
	});

	s.test('managed proxy browser execution', async a => {
		const report = await run({
			node: false,
			mjs: true,
			entryFile: './test-proxy-fixture.js',
			importmap: browserImportmap,
			vfsRoot: '../',
			ignoreCoverage: true,
			updateBaselines: false,
			reportPath: 'proxy-report.json',
			sources: new Map(),
			log: console.log.bind(console),
		});
		a.equal(report.success, true, JSON.stringify(report));
		await assertPortAvailable(43123);
	});

	s.test('managed proxy node execution', async a => {
		const dir = await mkdtemp(join(tmpdir(), 'cxl-spec-runner-'));
		try {
			const fixturePath = join(dir, 'proxy-fixture.mjs');
			const specUrl = import.meta.resolve('@cxl/spec');
			const serverPath = join(import.meta.dirname, 'test-proxy-server.js');
			const readinessUrl = new URL('./test-proxy-readiness.js', import.meta.url);
			await writeFile(
				fixturePath,
				`import { spec } from ${JSON.stringify(specUrl)};
import { waitForProxy } from ${JSON.stringify(readinessUrl.href)};
export default spec('managed proxy fixture', async s => {
	await s.proxy('/managed', {
		target: 'http://127.0.0.1:43125',
		command: ${JSON.stringify(process.execPath)},
		args: [${JSON.stringify(serverPath)}, '43125'],
	});
	await waitForProxy('http://127.0.0.1:43125/ready');
	s.test('starts service', async a => {
		const response = await fetch('http://127.0.0.1:43125/hello?value=1');
		a.equal(await response.text(), 'GET /hello?value=1 ');
	});
});`,
			);
			const report = await run({
				node: true,
				mjs: true,
				entryFile: fixturePath,
				ignoreCoverage: true,
				updateBaselines: false,
				reportPath: join(dir, 'proxy-report.json'),
				sources: new Map(),
				log: console.log.bind(console),
			});
			a.equal(report.success, true, JSON.stringify(report));
			await assertPortAvailable(43125);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	s.test('managed proxy process failures include output', async a => {
		const report = await run({
			node: false,
			mjs: true,
			entryFile: './test-proxy-failure-fixture.js',
			importmap: browserImportmap,
			vfsRoot: '../',
			ignoreCoverage: true,
			updateBaselines: false,
			reportPath: 'proxy-failure-report.json',
			sources: new Map(),
			log: console.log.bind(console),
		});
		const output = JSON.stringify(report);
		a.equal(report.success, false);
		a.ok(output.includes('service stdout'));
		a.ok(output.includes('service stderr'));
	});

	s.test('browser relative module imports', async a => {
		const dir = await mkdtemp(join(import.meta.dirname, 'modules-'));
		try {
			await writeFile(join(dir, 'value.mjs'), 'export default 42;');
			await writeFile(join(dir, 'control.js'), 'export default 7;');
			await writeFile(join(dir, 'test.js'), `import { spec } from '@cxl/spec';
import value from './value.mjs';
import control from './control.js';
export default spec('relative imports', s => s.test('modules', async a => {
	a.equal(value, 42);
	a.equal(control, 7);
	const response = await fetch(new URL('./value.mjs', import.meta.url));
	a.equal(response.headers.get('content-type'), 'text/javascript');
}));`);
			const report = await run({
				entryFile: `./${basename(dir)}/test.js`,
				importmap: browserImportmap,
				vfsRoot: '..',
				ignoreCoverage: true,
				reportPath: join(dir, 'report.json'),
				sources: new Map(),
				log: () => {},
			});
			a.ok(report.success, JSON.stringify(report.testReport));
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	s.test('browser binary static-file execution', async a => {
		const report = await run({
			node: false,
			mjs: true,
			entryFile: './test-binary-fixture.js',
			importmap: rootBrowserImportmap,
			vfsRoot: '../../',
			ignoreCoverage: true,
			updateBaselines: false,
			reportPath: 'binary-report.json',
			sources: new Map(),
			log: console.log.bind(console),
		});
		a.equal(report.success, true);
	});

	s.test('coverage', it => {
		const range = (startOffset: number, endOffset: number, count: number) => ({
			startOffset,
			endOffset,
			count,
		});

		it.should('merge intersecting worker blocks and preserve nested counts', a => {
			const worker = {
				functionName: 'worker',
				isBlockCoverage: true,
				ranges: [range(0, 10, 1), range(2, 7, 0)],
			};
			const first = { functions: [worker] };
			const second = {
				functions: [
					{
						...worker,
						ranges: [
							range(0, 10, 1),
							range(5, 9, 0),
							range(6, 8, 1),
						],
					},
				],
			};
			const expected = [
				{
					...worker,
					ranges: [
						range(0, 10, 2),
						range(2, 7, 1),
						range(5, 7, 0),
						range(6, 7, 1),
						range(7, 9, 1),
						range(7, 8, 2),
					],
				},
			];
			for (const records of [[first, second], [second, first]])
				a.equal(
					JSON.stringify(mergeScriptFunctions(records)),
					JSON.stringify(expected),
				);
			a.equal(worker.ranges[0]?.count, 1);
		});

		it.should('prefer detailed blocks to a function-only record', a => {
			const worker = {
				functionName: 'worker',
				isBlockCoverage: true,
				ranges: [range(0, 10, 1), range(2, 7, 0)],
			};
			const cold = {
				...worker,
				isBlockCoverage: false,
				ranges: [range(0, 10, 0)],
			};
			a.equal(
				JSON.stringify(
					mergeScriptFunctions([
						{ functions: [cold] },
						{ functions: [worker] },
					]),
				),
				JSON.stringify([worker]),
			);
		});

		const coverage: Coverage = [
			{
				url: 'index.js',
				functions: [
					{
						functionName: '',
						isBlockCoverage: true,
						ranges: [
							{ startOffset: 0, endOffset: 75, count: 1 },
							{ startOffset: 75, endOffset: 100, count: 0 },
						],
					},
					{
						functionName: 'unused',
						isBlockCoverage: true,
						ranges: [
							{ startOffset: 100, endOffset: 120, count: 0 },
						],
					},
				],
			},
			{
				url: 'test.js',
				functions: [
					{
						functionName: '',
						isBlockCoverage: true,
						ranges: [{ startOffset: 0, endOffset: 100, count: 1 }],
					},
				],
			},
		];

		const script = (url: string, count: number) => ({
			url,
			functions: [
				{ functionName: '', isBlockCoverage: true, ranges: [range(0, 100, count)] },
			],
		});

		for (const separator of ['/', '\\']) {
			it.should('exclude root and nested node_modules using ' + separator, async a => {
				const dependency = ['node_modules', 'pkg', 'index.js'].join(separator);
				const report = await generateReport(
					suite,
					[
						script('app.js', 1),
						script(dependency, 0),
						script('lib' + separator + dependency, 0),
					],
					{ entryFile: 'suite.js' },
				);
				const totals = report.summary.coverage;
				a.equal(report.coverage?.[0]?.url, 'app.js');
				a.equal(totals?.fileTotal, 1);
				a.equal(totals?.functionCovered, 1);
				a.equal(totals?.functionTotal, 1);
				a.equal(totals?.blockCovered, 100);
				a.equal(totals?.blockTotal, 100);
				a.equal(totals?.functionCoveragePct, 100);
				a.equal(totals?.blockCoveragePct, 100);
			});

			it.should('exclude expected node_modules using ' + separator, async a => {
				const dependency = ['node_modules', 'pkg', 'index.js'].join(separator);
				const nested = 'lib' + separator + dependency;
				for (const observed of [dependency, nested]) {
					const report = await generateReport(
						suite,
						[script('app.js', 1), script(observed, 1)],
						{
							entryFile: 'suite.js',
							expectedCoverageFiles: [
								script('app.js', 0),
								script(dependency, 0),
								script(nested, 0),
							],
						},
					);
					const totals = report.summary.coverage;
					a.equal(report.coverage?.[0]?.url, 'app.js');
					a.equal(totals?.fileTotal, 1);
					a.equal(totals?.functionTotal, 1);
					a.equal(totals?.blockCovered, 100);
					a.equal(totals?.blockTotal, 100);
				}
			});
		}

		it.should('keep the allowlist when only node_modules is expected', async a => {
			const report = await generateReport(suite, [script('app.js', 1)], {
				expectedCoverageFiles: [script('node_modules/pkg/index.js', 0)],
			});
			a.equal(report.summary.coverage?.fileTotal, 0);
		});

		it.should('count directories named node_modules_backup', async a => {
			const url = 'node_modules_backup/index.js';
			const report = await generateReport(suite, [script(url, 1)]);
			a.equal(report.coverage?.[0]?.url, url);
			a.equal(report.summary.coverage?.fileTotal, 1);
			const missing = await generateReport(suite, [], {
				expectedCoverageFiles: [script(url, 0)],
			});
			a.equal(missing.coverage?.[0]?.url, url);
			a.equal(missing.summary.coverage?.blockTotal, 100);
			a.equal(missing.summary.coverage?.blockCovered, 0);
		});

		it.should('exclude test entry from coverage summary', async a => {
			const report = await generateReport(suite, coverage, {
				entryFile: './test.js',
				expectedCoverageFiles: [
					{
						url: 'index.js',
						functions: [],
					},
					{
						url: 'missing.js',
						functions: [
							{
								functionName: '',
								isBlockCoverage: true,
								ranges: [
									{ startOffset: 0, endOffset: 80, count: 0 },
								],
							},
						],
					},
					{
						url: 'test.js',
						functions: [
							{
								functionName: '',
								isBlockCoverage: true,
								ranges: [
									{
										startOffset: 0,
										endOffset: 100,
										count: 0,
									},
								],
							},
						],
					},
				],
			});

			a.equal(report.coverage?.length, 2);
			a.equal(report.coverage?.[0]?.url, 'index.js');
			a.equal(report.coverage?.[1]?.url, 'missing.js');
			a.equal(report.summary.coverage?.blockCoveragePct, 37.5);
			a.equal(
				report.summary.coverage?.functionCoveragePct,
				33.33333333333333,
			);
		});

		it.should('keep production files with a suite basename', async a => {
			const report = await generateReport(suite, coverage, {
				entryFile: './test.js',
				additionalEntries: ['./tests/index.js'],
				expectedCoverageFiles: [{ url: 'index.js', functions: [] }],
			});
			a.equal(report.coverage?.[0]?.url, 'index.js');
		});

		it.should('deduplicate equivalent expected coverage paths', async a => {
			const report = await generateReport(suite, coverage, {
				entryFile: 'dist/project-server/test.js',
				expectedCoverageFiles: [
					{
						url: '/dist/project-server/index.js',
						functions: [],
					},
				],
			});

			a.equal(report.coverage?.length, 1);
			a.equal(report.coverage?.[0]?.url, 'index.js');
			a.equal(report.summary.coverage?.blockCoveragePct, 62.5);
		});

		it.should('ignore unexpected same-basename scripts in either order', async a => {
			for (const [expected, other] of [
				['index.js', 'vendor/index.js'],
				['index.js', '/dist/other/index.js'],
				['lib/index.js', 'index.js'],
				['/dist/pkg/index.js', 'vendor/index.js'],
			] as const) {
				const url = expected.replace('/dist/pkg/', '');
				const options = {
					entryFile: 'dist/pkg/test.js',
					expectedCoverageFiles: [script(expected, 0)],
				};
				for (const count of [0, 1]) {
					const actual = script(url, count);
					const unexpected = script(other, 1 - count);
					for (const scripts of [[actual, unexpected], [unexpected, actual], [unexpected]]) {
						const report = await generateReport(suite, scripts, options);
						const hits = scripts.includes(actual) ? count : 0;
						const totals = report.summary.coverage;
						a.equal(report.coverage?.[0]?.url, scripts.includes(actual) ? url : expected);
						a.equal(totals?.fileTotal, 1);
						a.equal(totals?.blockTotal, 100);
						a.equal(totals?.blockCovered, hits * 100);
						a.equal(totals?.functionCovered, hits);
					}
				}
			}
		});

		it.should('resolve nested Node aliases and exclude the suite without a coverage root', async a => {
			const suitePath = 'lib/suite.js';
			for (const entryFile of ['dist/spec-runner/' + suitePath, resolve(suitePath), suitePath]) {
				const report = await generateReport(suite, [script('index.js', 1), script('suite.js', 1)], {
					entryFile,
					expectedCoverageFiles: [
						script('/dist/spec-runner/index.js', 0),
						script('/dist/spec-runner/lib/index.js', 0),
						script('/dist/spec-runner/lib/suite.js', 0),
					],
				});
				a.equalValues(report.coverage?.map(file => file.url), ['index.js', '/dist/spec-runner/index.js']);
				a.equal(report.summary.coverage?.fileTotal, 2);
				a.equal(report.summary.coverage?.blockCoveragePct, 50);

				const other = await generateReport(suite, [script('index.js', 1)], {
					entryFile,
					expectedCoverageFiles: [script('/dist/other/index.js', 0)],
				});
				a.equal(other.summary.coverage?.blockCovered, 0);
			}
		});

		it.should('prefer exact coverage over package aliases and reject ambiguous aliases', async a => {
			const root = script('index.js', 0);
			const pkg = script('/spec-runner/index.js', 1);
			for (const scripts of [[root, pkg], [pkg, root], [pkg]]) {
				const report = await generateReport(suite, scripts, {
					entryFile: 'dist/spec-runner/test.js',
					coverageRoot: 'dist',
					expectedCoverageFiles: [root],
				});
				a.equal(report.summary.coverage?.blockCovered, scripts.includes(root) ? 0 : 100);
			}
			const report = await generateReport(suite, [script('index.js', 1)], {
				expectedCoverageFiles: [
					script('/dist/pkg/index.js', 0),
					script('/dist/other/index.js', 0),
				],
			});
			a.equal(report.summary.coverage?.fileTotal, 2);
			a.equal(report.summary.coverage?.blockCovered, 0);
		});

		it.should('keep VFS-rooted scripts distinct from suite-relative scripts', async a => {
			for (const expected of ['/spec-runner/index.js', 'index.js']) {
				const report = await generateReport(suite, [script('/index.js', 1)], {
					entryFile: 'dist/spec-runner/test.js',
					coverageRoot: 'dist',
					expectedCoverageFiles: [script(expected, 0)],
				});
				a.equal(report.coverage?.[0]?.url, expected);
				a.equal(report.summary.coverage?.blockCovered, 0);
			}
		});

		it.should('keep root and nested index coverage distinct', async a => {
			const paths = ['index.js', 'lib/index.js'];
			const file = (url: string, count: number) => ({
				url,
				functions: [
					{
						functionName: '',
						isBlockCoverage: true,
						ranges: [range(0, 100, count)],
					},
				],
			});

			for (const prefix of ['', '/dist/pkg/']) {
				const expectedCoverageFiles = paths.map(path => file(prefix + path, 0));
				const runs = [paths, paths.toReversed(), ...paths.map(path => [path])];
				for (const executed of runs) {
					const report = await generateReport(
						suite,
						executed.map(path => file(path, 1)),
						{ expectedCoverageFiles },
					);
					const totals = report.summary.coverage;
					a.equal(totals?.fileTotal, 2);
					a.equal(totals?.blockTotal, 200);
					a.equal(totals?.blockCovered, executed.length * 100);
					a.equal(totals?.functionTotal, 2);
					a.equal(totals?.functionCovered, executed.length);
					for (const path of paths) {
						const covered = executed.includes(path);
						const url = covered ? path : prefix + path;
						const entry = report.coverage?.find(item => item.url === url);
						a.equal(entry?.blockCovered, covered ? 100 : 0);
					}
				}
			}
		});

		it.should('exclude files outside expected coverage', async a => {
			const report = await generateReport(
				suite,
				[
					...coverage,
					{
						url: 'shared.js',
						functions: [
							{
								functionName: '',
								isBlockCoverage: true,
								ranges: [
									{ startOffset: 0, endOffset: 100, count: 1 },
								],
							},
						],
					},
				],
				{
					entryFile: './test.js',
					expectedCoverageFiles: [{ url: 'index.js', functions: [] }],
				},
			);

			a.equal(report.coverage?.length, 1);
			a.equal(report.coverage?.[0]?.url, 'index.js');
		});
	});

	s.test('benchmark baselines', async a => {
		const dir = await mkdtemp(join(tmpdir(), 'cxl-benchmark-'));
		const path = join(dir, 'benchmark.json');
		const withoutMachineId = () => ({ ...environment, cpu: 'unknown' });
		const getEnvironment = () => ({ ...withoutMachineId(), machine: 'machine-a' });
		const options = { baselinePath: dir };
		const result = (suite: JsonResult) => suite.tests[0]?.results[0];
		try {
			const missingSuite = benchmarkSuite(1);
			const missing = await processBenchmarks(
				missingSuite, getEnvironment, options, false,
			);
			a.equal(missing?.benchmarks['suite > case']?.comparison.status, 'new');
			a.equal(result(missingSuite)?.success, false);
			a.equal(existsSync(path), false);

			const refusedCapture = benchmarkSuite(1);
			await processBenchmarks(refusedCapture, withoutMachineId, {
				...options, updateBaselines: true,
			}, false);
			a.equal(result(refusedCapture)?.success, false);
			a.equal(existsSync(path), false);

			await processBenchmarks(
				benchmarkSuite(1), getEnvironment, { ...options, updateBaselines: true }, false,
			);
			await processBenchmarks(
				benchmarkSuite(2), () => ({ ...getEnvironment(), machine: 'machine-b' }),
				{ ...options, updateBaselines: true },
				false,
			);
			const baseline = await readFile(path, 'utf8');

			const matched = benchmarkSuite(1);
			await processBenchmarks(matched, getEnvironment, options, false);
			a.equal(result(matched)?.success, true);

			const ambiguous = benchmarkSuite(2);
			await processBenchmarks(ambiguous, withoutMachineId, {
				baselinePath: dir, benchmarkPolicy: 'compare',
			}, false);
			a.equal(result(ambiguous)?.success, false);
			a.ok(result(ambiguous)?.failureMessage.includes('No usable machine ID'));

			const otherHost = benchmarkSuite(1);
			await processBenchmarks(otherHost, () => ({ ...getEnvironment(), machine: 'machine-c' }), options, false);
			a.equal(result(otherHost)?.success, false);

			const renamed = { ...benchmarkSuite(1), name: 'renamed' };
			await processBenchmarks(renamed, getEnvironment, options, false);
			a.equal(result(renamed)?.success, false);

			const duplicate = benchmarkSuite(1);
			duplicate.tests.push(...benchmarkSuite(1).tests);
			const ambiguousReference = await processBenchmarks(duplicate, getEnvironment, options, false);
			a.equal(ambiguousReference?.benchmarks['suite > case']?.comparison.status, 'incompatible');
			a.ok(duplicate.tests.every(test => test.results[0]?.success === false));

			const regressionSuite = benchmarkSuite(2);
			const regression = await processBenchmarks(
				regressionSuite, getEnvironment, options, false,
			);
			a.equal(
				regression?.benchmarks['suite > case']?.comparison.status,
				'regressed',
			);
			a.equal(result(regressionSuite)?.success, false);

			const incompatibleSuite = benchmarkSuite(1, 2);
			const incompatible = await processBenchmarks(incompatibleSuite, getEnvironment, options, false);
			a.equal(
				incompatible?.benchmarks['suite > case']?.comparison.status,
				'incompatible',
			);
			a.equal(result(incompatibleSuite)?.success, false);
			a.equal(await readFile(path, 'utf8'), baseline);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	s.test('browser benchmark execution', async a => {
		const dir = await mkdtemp(join(tmpdir(), 'cxl-benchmark-browser-'));
		try {
			const report = await run({
				node: false,
				mjs: true,
				entryFile: './test-benchmark-fixture.js',
				importmap: browserImportmap,
				vfsRoot: '../',
				ignoreCoverage: true,
				benchmarkPolicy: 'report',
				updateBaselines: false,
				baselinePath: dir,
				reportPath: 'benchmark-report.json',
				sources: new Map(),
				log: console.log.bind(console),
			});
			a.equal(report.success, true);
			a.equal(Object.keys(report.benchmark?.benchmarks ?? {}).length, 2);
			a.equal(existsSync(join(dir, 'benchmark.json')), false);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	s.test('benchmark capture preserves the reference on failed or filtered runs', async a => {
		const dir = await mkdtemp(join(tmpdir(), 'cxl-benchmark-capture-'));
		const path = join(dir, 'benchmark.json');
		const options = { baselinePath: dir, updateBaselines: true };
		const getEnvironment = () => ({ ...environment, machine: 'machine-a' });
		try {
			await processBenchmarks(benchmarkSuite(1), getEnvironment, options, false);
			const baseline = await readFile(path, 'utf8');
			const failed = benchmarkSuite(2);
			failed.results.push({ success: false, failureMessage: 'Another benchmark failed' });
			await processBenchmarks(failed, getEnvironment, options, false);
			a.equal(await readFile(path, 'utf8'), baseline);

			const filtered = benchmarkSuite(3);
			const filteredOptions = { ...options, grep: /case/ };
			await processBenchmarks(filtered, getEnvironment, filteredOptions, false);
			a.equal(filtered.tests[0]?.results[0]?.success, false);
			a.equal(await readFile(path, 'utf8'), baseline);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	s.test('isolated Node benchmark reports', async a => {
		const options = {
			node: true,
			mjs: true,
			entryFile: './test-benchmark-node-fixture.js',
			reportPath: 'benchmark-report.json',
			sources: new Map(),
			log: console.log.bind(console),
		};
		const blocked = await run({ ...options, benchmarkPolicy: 'compare' });
		a.equal(blocked.success, false);
		a.equal(blocked.summary.failureCount, 1);
		a.ok(blocked.testReport.tests[0]?.results[0]?.failureMessage.includes('V8 coverage'));
		const previous = JSON.stringify(blocked.testReport);

		const covered = await run(options);
		a.ok(covered.coverage);
		const uncovered = await run({
			...options, ignoreCoverage: true, benchmarkPolicy: 'report',
		});
		for (const report of [covered, uncovered]) {
			a.equal(report.success, true);
			a.equal(report.summary.failureCount, 0);
			a.equal(report.testReport.tests.length, 1);
			a.equal(report.testReport.tests[0]?.results.length, 1);
			a.equal(Object.values(report.benchmark?.benchmarks ?? {})[0]?.comparison.status, 'not-compared');
		}
		a.equal(JSON.stringify(blocked.testReport), previous);
	});

	s.test('node benchmark execution', async a => {
		const dir = await mkdtemp(join(tmpdir(), 'cxl-benchmark-node-'));
		const path = join(dir, 'benchmark.json');
		try {
			const options = {
				node: true,
				mjs: true,
				entryFile: './test-benchmark-node-fixture.js',
				baselinePath: dir,
				reportPath: 'benchmark-report.json',
				sources: new Map(),
				log: console.log.bind(console),
			};
			let baseline: string | undefined;
			const checkBaseline = async () => {
				if (baseline === undefined) a.equal(existsSync(path), false);
				else a.equal(await readFile(path, 'utf8'), baseline);
			};
			const checkCovered = async () => {
				const covered = await run(options);
				a.ok(covered.coverage);
				a.equal(covered.success, true);
				a.equal(Object.values(covered.benchmark?.benchmarks ?? {})[0]?.comparison.status, 'not-compared');
				await checkBaseline();
			};
			const { machine } = await getNodeBenchmarkEnvironment();
			if (!machine) await checkCovered();
			const report = await run({
				...options, ignoreCoverage: true, updateBaselines: true,
			});
			const benchmarks = Object.values(report.benchmark?.benchmarks ?? {});
			a.equal(benchmarks.length, 1);
			a.ok(report.benchmark?.fingerprint.browser.startsWith('Node/'));
			a.equal(report.benchmark?.fingerprint.machine, machine);
			if (machine) {
				a.equal(report.success, true);
				a.ok(/^[a-f\d]{64}$/.test(machine));
				baseline = await readFile(path, 'utf8');
				await checkCovered();
			} else {
				a.equal(report.success, false);
				a.equal(benchmarks[0]?.comparison.status, 'incompatible');
				a.ok(benchmarks[0]?.comparison.reason?.includes('No usable machine ID'));
				a.equal(existsSync(path), false);
			}

			for (const benchmarkPolicy of ['compare', 'capture'] as const) {
				const blocked = await run({ ...options, benchmarkPolicy });
				a.ok(blocked.coverage);
				a.equal(blocked.success, false);
				a.ok(blocked.benchmark?.environment !== report.benchmark?.environment);
				a.ok(Object.values(blocked.benchmark?.benchmarks ?? {})[0]?.comparison.reason?.includes('--ignoreCoverage'));
				await checkBaseline();
			}
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	s.test('instrumented benchmark capture', async a => {
		const dir = await mkdtemp(join(tmpdir(), 'cxl-instrumented-benchmark-'));
		try {
			const { code, stderr } = await runFailingCli(
				[
					'./test-benchmark-node-fixture.js',
					'--node', '--ignoreCoverage',
					'--baselinePath', dir, '--updateBaselines',
					'--reportPath', join(dir, 'report.json'),
					'--documentPath', join(dir, 'report.html'),
				],
				[
					'--inspect=0',
					'--cpu-prof', `--cpu-prof-dir=${dir}`,
					'--trace-event-categories=node',
					`--trace-event-file-pattern=${join(dir, 'trace.json')}`,
				],
				{ ...process.env, NODE_V8_COVERAGE: join(dir, 'coverage') },
			);
			a.equal(code, 1);
			for (const reason of ['the Node debugger', '--cpu-prof', 'Node trace events', 'NODE_V8_COVERAGE'])
				a.ok(stderr.includes(reason), stderr);
			a.equal(existsSync(join(dir, 'benchmark.json')), false);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	s.test('browser drag execution', async a => {
		const report = await run({
			node: false,
			mjs: true,
			entryFile: './test-drag-fixture.js',
			importmap: browserImportmap,
			vfsRoot: '../',
			ignoreCoverage: true,
			updateBaselines: false,
			reportPath: 'drag-report.json',
			sources: new Map(),
			log: console.log.bind(console),
		});
		a.equal(report.success, true);
	});

	s.test('browser keyboard execution', async a => {
		const report = await run({
			node: false,
			mjs: true,
			entryFile: './test-keyboard-fixture.js',
			importmap: browserImportmap,
			vfsRoot: '../',
			ignoreCoverage: true,
			updateBaselines: false,
			reportPath: 'keyboard-report.json',
			sources: new Map(),
			log: console.log.bind(console),
		});
		a.equal(report.success, true);
	});
});

const runSuite = tester.run.bind(tester);
tester.run = (...args) => {
	const bridge = globalThis.__cxlRunner;
	globalThis.__cxlRunner = () => ({
		success: true,
		failureMessage: 'Concurrency',
		concurrency: 1,
	});
	try {
		return runSuite(...args);
	} finally {
		globalThis.__cxlRunner = bridge;
	}
};

export default tester;

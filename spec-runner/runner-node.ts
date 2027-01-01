import { realpath } from 'fs/promises';
import { resolve, dirname, isAbsolute, relative, sep } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import * as inspector from 'inspector';

import type {
	Test,
	JsonResult,
	Result,
	RunnerCommand,
} from '@cxl/spec';
import type { SpecRunner } from './index.js';

import { mergeScriptFunctions } from './coverage.js';
import { generateReport } from './report.js';
import { writeSpecificationDocument } from './specification-file.js';
import { ProxyManager } from './runner-puppeteer.js';
import {
	getHostBenchmarkInstrumentation,
	getNodeBenchmarkEnvironment,
	processBenchmarks,
} from './benchmark.js';
import { registerImportMap } from './importmap.js';

let suiteRunId = 0;

type RunnerBridge = (command: RunnerCommand) => Promise<Result> | Result;

declare global {
	var __cxlRunner: RunnerBridge | undefined;
}

function post(
	session: inspector.Session,
	msg: 'Profiler.takePreciseCoverage',
): Promise<inspector.Profiler.TakePreciseCoverageReturnType>;
function post(session: inspector.Session, msg: string, params?: object): Promise<void>;
function post(session: inspector.Session, msg: string, params = {}) {
	return new Promise<unknown>((resolve, reject) => {
		session.post(msg, params, (err, result) =>
			err ? reject(err) : resolve(result),
		);
	});
}

function suiteRelativePath(root: string, path: string) {
	const rel = relative(root, path);
	if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel))
		return undefined;
	return rel;
}

async function recordCoverage(
	session: inspector.Session,
	cb: () => Promise<JsonResult>,
	rootPath: string,
) {
	const physicalRoot = await realpath(rootPath).catch(() => rootPath);
	await post(session, 'Profiler.enable');
	await post(session, 'Profiler.startPreciseCoverage', { detailed: true });
	const result = await cb();
	const coverage = await post(session, 'Profiler.takePreciseCoverage');
	await post(session, 'Profiler.stopPreciseCoverage');
	await post(session, 'Profiler.disable');

	const files = new Map<string, inspector.Profiler.ScriptCoverage[]>();
	const scripts = coverage.result.flatMap(n => {
		if (!n.url || n.url.startsWith('node:')) return [];
		if (n.url.startsWith('file:')) {
			let path: string;
			try {
				path = fileURLToPath(n.url);
			} catch {
				return [];
			}
			const rel = suiteRelativePath(rootPath, path) ??
				(physicalRoot !== rootPath && suiteRelativePath(physicalRoot, path));
			if (!rel) return [];
			n.url = rel;
			const group = files.get(rel);
			if (group) {
				group.push(n);
				return [];
			}
			files.set(rel, [n]);
		}
		return [n];
	});
	for (const group of files.values()) {
		const first = group[0];
		if (first && group.length > 1)
			first.functions = mergeScriptFunctions(group);
	}
	return { coverage: scripts, result };
}

export default async function runNode(app: SpecRunner) {
	const proxies = new ProxyManager(message => app.log(message));

	async function runSuite() {
		const stdout = process.stdout.write;
		const stderr = process.stderr.write;
		const previousRunner = globalThis.__cxlRunner;
		const importMap = registerImportMap(
			app.importmap,
			resolve(app.vfsRoot ?? '.'),
		);
		const ignoreOutput = () => true;
		globalThis.__cxlRunner = command => {
			if (command.type === 'concurrency')
				return {
					success: true,
					failureMessage: 'Concurrency',
					concurrency: 6,
				};
			if (command.type === 'proxy' || command.type === 'proxyService')
				return proxies.register(command);
			if (command.type === 'proxyRelease')
				return proxies.release(command.registrationId);
			return {
				success: false,
				failureMessage: `Feature not supported: ${command.type}`,
			};
		};
		if (!app.verbose) {
			process.stdout.write = ignoreOutput;
			process.stderr.write = ignoreOutput;
		}
		try {
			const entry = pathToFileURL(suitePath);
			entry.searchParams.set('run', String(++suiteRunId));
			const module: { default: Test } = await import(entry.href);
			const suite = module.default;
			return await suite.run(app.grep).then(() => suite);
		} finally {
			importMap?.deregister();
			process.stdout.write = stdout;
			process.stderr.write = stderr;
			try {
				await proxies.close();
			} finally {
				globalThis.__cxlRunner = previousRunner;
			}
		}
	}

	async function writeDocument(suite: JsonResult) {
		await writeSpecificationDocument(app.documentPath, suite, {
			baselinePath: app.baselinePath,
		});
		if (app.documentPath) app.onGeneratedFile?.(app.documentPath);
	}

	const entryFile = app.entryFile;
	const suitePath = resolve(entryFile);
	if (app.verbose) {
		app.log(`Runner: Node ${process.version}`);
		app.log(`Suite: ${suitePath}`);
	}

	if (app.inspect) {
		inspector.open();
		console.log(`Waiting for debugger (${inspector.url()})`);
		inspector.waitForDebugger();
	}

	const instrumentation = getHostBenchmarkInstrumentation();

	if (app.ignoreCoverage) {
		const suite = await runSuite();
		const benchmark = await processBenchmarks(
			suite, getNodeBenchmarkEnvironment, app, false, instrumentation,
		);
		await writeDocument(suite);
		const report = await generateReport(suite);
		report.benchmark = benchmark;
		return report;
	} else {
		const session = new inspector.Session();
		session.connect();
		const { result, coverage } = await recordCoverage(
			session,
			runSuite,
			dirname(suitePath),
		);
		if (process.argv.includes('--inspect')) {
			console.log('Press any key to continue');
			await new Promise(res => process.stdin.once('data', res));
		}
		const benchmark = await processBenchmarks(
			result, getNodeBenchmarkEnvironment, app, true, instrumentation,
		);
		await writeDocument(result);
		const report = await generateReport(result, coverage, {
			entryFile: app.entryFile,
			coverageRoot: app.vfsRoot,
			expectedCoverageFiles: app.expectedCoverageFiles,
		});
		report.benchmark = benchmark;
		return report;
	}
}

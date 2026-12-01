import { execFile } from 'child_process';
import { createHash, createHmac } from 'crypto';
import { mkdir, readFile, writeFile } from 'fs/promises';
import { cpus } from 'os';
import { join } from 'path';
import { url as inspectorUrl } from 'node:inspector';
import { getEnabledCategories } from 'node:trace_events';
import { promisify } from 'util';
import { getErrorCode, readJson } from '@cxl/program';

import type { BenchmarkData, JsonResult, Result } from '@cxl/spec';
import type { SpecRunner } from './index.js';
import { renderTestReport } from './report.js';

export interface BenchmarkEnvironment {
	browser: string;
	platform: string;
	architecture: string;
	cpu: string;
	gpu: string;
	profile: string;
	machine?: string;
	instrumentation?: string;
}

export interface BenchmarkComparison {
	change?: number;
	reason?: string;
	status:
		| 'improved'
		| 'inconclusive'
		| 'incompatible'
		| 'new'
		| 'not-compared'
		| 'regressed'
		| 'slower'
		| 'unchanged';
}

export interface BenchmarkResult extends BenchmarkData {
	comparison: BenchmarkComparison;
}

export interface BenchmarkEnvironmentResult {
	fingerprint: BenchmarkEnvironment;
	benchmarks: Record<string, BenchmarkData>;
}

export interface BenchmarkBaseline {
	version: 1;
	environments: Record<string, BenchmarkEnvironmentResult>;
}

export interface BenchmarkReport {
	environment: string;
	fingerprint: BenchmarkEnvironment;
	benchmarks: Record<string, BenchmarkResult>;
}

const execFileAsync = promisify(execFile);

function normalizeMachineId(raw?: string) {
	const id = raw?.trim().toLowerCase().replaceAll('-', '');
	return id && /^[a-f\d]{32}$/.test(id) && !/^(?:0{32}|f{32})$/.test(id)
		? id
		: undefined;
}

async function readMachineId() {
	if (process.platform === 'linux') {
		for (const path of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
			const id = normalizeMachineId(await readFile(path, 'utf8').catch(() => undefined));
			if (id) return id;
		}
	} else if (process.platform === 'darwin') {
		const result = await execFileAsync('/usr/sbin/ioreg', [
			'-r', '-d', '1', '-c', 'IOPlatformExpertDevice',
		], { timeout: 1500 }).catch(() => undefined);
		return normalizeMachineId(result?.stdout.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/)?.[1]);
	} else if (process.platform === 'win32' && process.env.SystemRoot) {
		const result = await execFileAsync(join(process.env.SystemRoot, 'System32', 'reg.exe'), [
			'query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid', '/reg:64',
		], { timeout: 1500, windowsHide: true }).catch(() => undefined);
		return normalizeMachineId(result?.stdout.match(/^[ \t]*MachineGuid[ \t]+REG_SZ[ \t]+(\S+)/im)?.[1]);
	}
}

export async function createBenchmarkEnvironment(
	browser: string,
	gpu: string,
	profile: string,
): Promise<BenchmarkEnvironment> {
	const machineId = await readMachineId();
	return {
		browser,
		platform: process.platform,
		architecture: process.arch,
		cpu: cpus()[0]?.model ?? '',
		gpu,
		profile,
		...(machineId && {
			machine: createHmac('sha256', Buffer.from(machineId, 'hex'))
				.update('cxl/spec-runner/benchmark-machine-v1')
				.digest('hex'),
		}),
	};
}

export function getNodeBenchmarkEnvironment() {
	return createBenchmarkEnvironment(
		`Node/${process.version}`,
		'',
		JSON.stringify([process.env.NODE_OPTIONS ?? '', ...process.execArgv]),
	);
}

export function getHostBenchmarkInstrumentation() {
	const args = [
		...process.execArgv,
		...(process.env.NODE_OPTIONS?.match(/(?:[^\s"]|"(?:\\.|[^"\\])*")+/g) ?? []),
	];
	const flag = args
		.map(arg => arg.replaceAll('"', '').replaceAll('_', '-').split('=')[0])
		.find(name => name && /^--(?:cpu-prof|heap-prof|prof|perf-(?:basic-)?prof|trace-(?!event-).+)$/.test(name));
	return [
		process.env.NODE_V8_COVERAGE ? 'NODE_V8_COVERAGE' : undefined,
		inspectorUrl() ? 'the Node debugger' : undefined,
		getEnabledCategories() ? 'Node trace events' : undefined,
		flag,
	].filter(Boolean).join(', ');
}

interface CollectedBenchmark {
	name: string;
	data: BenchmarkData;
	result: Result;
}

function environmentId(environment: BenchmarkEnvironment) {
	return createHash('sha256')
		.update(JSON.stringify(
			Object.entries(environment).sort(([a], [b]) => a.localeCompare(b)),
		))
		.digest('hex');
}

function collectBenchmarks(
	test: JsonResult,
	parent: string,
	out: CollectedBenchmark[],
) {
	if (test.skipped) return;
	const path = parent ? `${parent} > ${test.name}` : test.name;
	for (const result of test.results)
		if (result.data?.type === 'benchmark')
			out.push({ name: path, data: result.data, result });
	for (const child of test.only.length ? test.only : test.tests)
		collectBenchmarks(child, path, out);
}

function compatible(a: BenchmarkData['options'], b: BenchmarkData['options']) {
	return (
		a.warmup === b.warmup &&
		a.sampleTime === b.sampleTime &&
		a.samples === b.samples
	);
}

function compareBenchmark(
	current: BenchmarkData,
	baseline: Partial<BenchmarkData> | undefined,
): BenchmarkComparison {
	if (!baseline)
		return { status: 'new', reason: 'No reference for this benchmark' };
	if (!baseline.options || !compatible(current.options, baseline.options))
		return {
			status: 'incompatible',
			reason: 'Benchmark sampling options changed',
		};
	const { median, mad } = baseline;
	if (
		median === undefined ||
		!Number.isFinite(median) ||
		median <= 0 ||
		mad === undefined ||
		!Number.isFinite(mad) ||
		mad < 0
	)
		return {
			status: 'incompatible',
			reason: 'Invalid benchmark reference timings',
		};

	const change = (current.median / median - 1) * 100;
	const delta = current.median - median;
	const noise = 3 * Math.sqrt(current.mad ** 2 + mad ** 2);
	if (Math.abs(delta) <= noise) return { change, status: 'inconclusive' };
	if (change < 0) return { change, status: 'improved' };
	const threshold = current.options.maxRegression;
	if (threshold !== undefined && change > threshold)
		return { change, status: 'regressed' };
	return { change, status: change === 0 ? 'unchanged' : 'slower' };
}

async function readBaseline(path: string) {
	try {
		const baseline = await readJson<{
			version?: number;
			environments?: Record<string, Partial<BenchmarkEnvironmentResult>>
				| unknown[] | string | number | boolean | null;
		} | null>(path);
		const environments = baseline?.environments;
		return baseline?.version === 1 &&
			environments &&
			typeof environments === 'object' &&
			!Array.isArray(environments)
			? environments
			: null;
	} catch (error) {
		if (error instanceof SyntaxError) return null;
		if (error instanceof Error && getErrorCode(error) === 'ENOENT') return;
		throw error;
	}
}

async function prepareReference(
	baselinePath: string,
	id: string,
	fingerprint: BenchmarkEnvironment,
	collected: CollectedBenchmark[],
	capture?: { suite: JsonResult; grep?: RegExp; onGeneratedFile?: (path: string) => void },
): Promise<{
	comparison?: BenchmarkComparison;
	benchmarks?: Record<string, BenchmarkData>;
}> {
	const path = join(baselinePath, 'benchmark.json');
	const environments = await readBaseline(path);
	if (environments === null)
		return {
			comparison: {
				status: 'incompatible',
				reason: `Invalid benchmark baseline in ${path}`,
			},
		};

	if (capture) {
		const reason = capture.grep
			? 'Remove --grep to capture a complete benchmark baseline'
			: renderTestReport(capture.suite).failureCount
				? 'All tests must pass before capturing a benchmark baseline'
				: undefined;
		if (reason) return { comparison: { status: 'not-compared', reason } };

		const updated = environments ?? {};
		updated[id] = {
			fingerprint,
			benchmarks: Object.fromEntries(collected.map(({ name, data }) => [name, data])),
		};
		await mkdir(baselinePath, { recursive: true });
		await writeFile(path, JSON.stringify({ version: 1, environments: updated }, null, 2));
		capture.onGeneratedFile?.(path);
		return { comparison: { status: 'not-compared' } };
	}

	const reference = environments?.[id];
	if (!reference)
		return {
			comparison: {
				status: 'new',
				reason: environments
					? 'No benchmark baseline for this machine and runtime; capture it with --updateBaselines'
					: `Missing benchmark baseline ${path}; capture it with --updateBaselines`,
			},
		};
	if (
		!reference.fingerprint ||
		environmentId(reference.fingerprint) !== id ||
		!reference.benchmarks
	)
		return {
			comparison: {
				status: 'incompatible',
				reason: 'Benchmark reference does not match the current environment',
			},
		};
	return { benchmarks: reference.benchmarks };
}

export async function processBenchmarks(
	suite: JsonResult,
	getEnvironment: () => BenchmarkEnvironment | Promise<BenchmarkEnvironment>,
	options: Pick<SpecRunner,
		'baselinePath' | 'benchmarkPolicy' |
		'grep' | 'onGeneratedFile' | 'updateBaselines' | 'verbose'
	>,
	coverage: boolean,
	hostInstrumentation?: string,
): Promise<BenchmarkReport | undefined> {
	const { baselinePath, benchmarkPolicy, grep, onGeneratedFile } = options;
	const collected: CollectedBenchmark[] = [];
	collectBenchmarks(suite, '', collected);
	if (!collected.length) {
		if (benchmarkPolicy && benchmarkPolicy !== 'report')
			suite.results.push({
				success: false,
				failureMessage: 'No benchmarks found in the requested benchmark run',
			});
		return;
	}

	const policy = benchmarkPolicy ?? (
		options.updateBaselines ? 'capture' : baselinePath && !coverage ? 'compare' : 'report'
	);
	const requested = policy !== 'report';
	const instrumentation = [
		coverage ? 'V8 coverage (rerun with --ignoreCoverage)' : undefined,
		hostInstrumentation,
		options.verbose ? 'verbose output (rerun without --verbose)' : undefined,
	].filter(Boolean).join(', ');
	const fingerprint = {
		...(await getEnvironment()),
		...(instrumentation && { instrumentation }),
	};
	const id = environmentId(fingerprint);
	let comparison: BenchmarkComparison | undefined;
	let reference: Record<string, BenchmarkData> | undefined;

	if (instrumentation)
		comparison = { status: 'not-compared', reason: `Disable ${instrumentation}` };
	else if (!requested)
		comparison = { status: 'not-compared' };
	else if (!fingerprint.machine)
		comparison = {
			status: 'incompatible',
			reason: 'No usable machine ID found; run benchmarks on a host with a stable OS machine ID',
		};
	else if (!baselinePath)
		comparison = { status: 'new', reason: 'Set --baselinePath to the benchmark reference directory' };
	else if (new Set(collected.map(({ name }) => name)).size !== collected.length)
		comparison = { status: 'incompatible', reason: 'Benchmark names must be unique' };
	else
		({ comparison, benchmarks: reference } = await prepareReference(
			baselinePath, id, fingerprint, collected,
			policy === 'capture' ? { suite, grep, onGeneratedFile } : undefined,
		));

	const benchmarks = Object.fromEntries(collected.map(({ name, data, result }) => {
		const compared = comparison ?? compareBenchmark(data, reference?.[name]);
		if (compared.status === 'regressed') {
			result.success = false;
			result.failureMessage = `Benchmark regressed ${compared.change?.toFixed(2)}%`;
		} else if (requested && compared.reason) {
			result.success = false;
			result.failureMessage = `Benchmark not compared: ${compared.reason}`;
		}
		return [name, { ...data, comparison: compared }];
	}));

	return {
		environment: id,
		fingerprint,
		benchmarks,
	};
}

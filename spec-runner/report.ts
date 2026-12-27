import type {
	BenchmarkData,
	JsonResult,
	FigureData,
} from '@cxl/spec';
import type { BenchmarkReport } from './benchmark.js';
import { writeFile } from 'fs/promises';
import { basename, dirname, relative, resolve } from 'path';

export interface TestResult {
	success: boolean;
	failureMessage: string;
	message?: string;
	stack?: string;
	data?: FigureData | BenchmarkData;
}

export interface CoverageRange {
	startOffset: number;
	endOffset: number;
	count: number;
}

export interface TestReport {
	name: string;
	failureCount: number;
	testCount: number;
	results: TestResult[];
	tests: TestReport[];
	runTime: number;
	timeout: number;
}

export interface FunctionCoverage {
	functionName: string;
	ranges: CoverageRange[];
	isBlockCoverage: boolean;
}

export type Coverage = TestCoverage[];

export interface CoverageFunctionReport {
	functionName: string;
	blockTotal: number;
	blockCovered: number;
	blockCoveragePct: number;
	covered: boolean;
}

export interface CoverageSummary {
	fileTotal: number;
	functionTotal: number;
	functionCovered: number;
	functionCoveragePct: number;
	blockTotal: number;
	blockCovered: number;
	blockCoveragePct: number;
}

export interface ReportSummary {
	testTotal: number;
	failureCount: number;
	coverage?: CoverageSummary;
}

export interface Report {
	success: boolean;
	summary: ReportSummary;
	testReport: TestReport;
	coverage?: TestCoverageReport[];
	benchmark?: BenchmarkReport;
}

export interface ReportOptions {
	entryFile?: string;
	additionalEntries?: string[];
	coverageRoot?: string;
	expectedCoverageFiles?: TestCoverage[];
}

export interface TestCoverage {
	url: string;
	functions: FunctionCoverage[];
}

export interface TestCoverageReport {
	url: string;
	functions: FunctionCoverage[];
	functionTotal?: number;
	functionCovered?: number;
	blockTotal: number;
	blockCovered: number;
	functionReports: CoverageFunctionReport[];
	functionCoveragePct: number;
	blockCoveragePct: number;
}

export function writeReport(path: string, report: Report) {
	return writeFile(path, JSON.stringify(report));
}

function calculateCoverage(coverage: TestCoverage[]) {
	const result: TestCoverageReport[] = [];

	for (const cov of coverage) {
		let functionTotal = 0;
		let functionCovered = 0;
		let blockTotal = 0;
		let blockCovered = 0;
		const functionReports: CoverageFunctionReport[] = [];

		for (const fnCov of cov.functions) {
			let functionBlockTotal = 0;
			let functionBlockCovered = 0;

			for (const range of fnCov.ranges) {
				const len = range.endOffset - range.startOffset;
				functionBlockTotal += len;
				blockTotal += len;
				if (range.count) {
					functionBlockCovered += len;
					blockCovered += len;
				}
			}

			const covered = functionBlockCovered > 0;
			functionTotal++;
			if (covered) functionCovered++;

			functionReports.push({
				functionName: fnCov.functionName,
				blockTotal: functionBlockTotal,
				blockCovered: functionBlockCovered,
				blockCoveragePct: functionBlockTotal
					? (functionBlockCovered / functionBlockTotal) * 100
					: 100,
				covered,
			});
		}

		result.push({
			url: cov.url,
			functions: cov.functions,
			functionReports,
			functionTotal,
			functionCovered,
			blockTotal,
			blockCovered,
			functionCoveragePct: functionTotal
				? (functionCovered / functionTotal) * 100
				: 100,
			blockCoveragePct: blockTotal ? (blockCovered / blockTotal) * 100 : 100,
		});
	}

	return result;
}

function normalizePath(path: string) {
	return path.replace(/\\/g, '/').replace(/^\.\//, '');
}

function inferredCoverageRoot(directory: string) {
	const dist = directory.match(/^(.*\/)?dist\/[^/]+(?:\/|$)/);
	if (dist) return dist[1] ?? '.';
}

function coverageRoot(directory: string, options?: ReportOptions) {
	return options?.coverageRoot ??
		inferredCoverageRoot(directory) ??
		(options?.entryFile ? inferredCoverageRoot(normalizePath(resolve(directory))) : undefined);
}

function coverageAlias(directory: string, root?: string) {
	if (root === undefined)
		return (path: string) => path.match(/^\/dist\/[^/]+\/(.+)$/)?.[1];

	const suite = normalizePath(relative(root, directory));
	const prefix = suite ? '/' + suite + '/' : '/';
	return (path: string) => {
		if (!path.startsWith('/')) return prefix + path;
		if (path.startsWith(prefix)) return path.slice(prefix.length);
	};
}

function expectedCoveragePaths(files: TestCoverage[], directory: string, root?: string) {
	const aliasFor = coverageAlias(directory, root);
	const paths = new Map<string, string | undefined>();
	for (const file of files) {
		const key = normalizePath(file.url);
		const alias = aliasFor(key);
		if (alias)
			paths.set(alias, paths.has(alias) && paths.get(alias) !== key ? undefined : key);
	}
	for (const file of files) {
		const key = normalizePath(file.url);
		paths.set(key, key);
	}
	return paths;
}

function generateCoverageReport(
	coverage: Coverage,
	options?: ReportOptions,
) {
	const suiteDirectory = dirname(normalizePath(options?.entryFile ?? '.'));
	const root = coverageRoot(suiteDirectory, options);
	const entries = new Set(
		[options?.entryFile, ...(options?.additionalEntries ?? [])]
			.filter((entry): entry is string => !!entry)
			.map(entry => resolve(normalizePath(entry))),
	);

	function isTestCoverageFile(url: string) {
		const path = normalizePath(url);
		return /^test(?:-.+)?\.js$/.test(basename(path)) ||
			entries.has(path.startsWith('/')
				? resolve(root ?? suiteDirectory, path.slice(1))
				: resolve(suiteDirectory, path));
	}

	const filtered = new Map<string, TestCoverage>();
	const ignoreRegex = /(?:^|\/)node_modules(?:\/|$)/;
	const expected = options?.expectedCoverageFiles?.filter(
		file => !ignoreRegex.test(normalizePath(file.url)),
	);
	const paths = expected && expectedCoveragePaths(expected, suiteDirectory, root);
	for (const script of coverage) {
		const url = script.url;
		const normalized = normalizePath(url);
		if (ignoreRegex.test(normalized)) continue;
		const path = paths ? paths.get(normalized) : normalized;
		if (path === undefined || isTestCoverageFile(url)) continue;
		if (filtered.has(path) && path !== normalized) continue;
		filtered.set(path, script);
	}

	for (const file of expected ?? []) {
		const path = normalizePath(file.url);
		if (
			!isTestCoverageFile(file.url) &&
			!filtered.has(path)
		) {
			filtered.set(path, file);
		}
	}

	return calculateCoverage([...filtered.values()]);
}

function summarizeCoverage(
	coverage?: TestCoverageReport[],
): CoverageSummary | undefined {
	if (!coverage) return undefined;

	let functionTotal = 0;
	let functionCovered = 0;
	let blockTotal = 0;
	let blockCovered = 0;

	for (const cov of coverage) {
		functionTotal += cov.functionTotal ?? 0;
		functionCovered += cov.functionCovered ?? 0;
		blockTotal += cov.blockTotal;
		blockCovered += cov.blockCovered;
	}

	return {
		fileTotal: coverage.length,
		functionTotal,
		functionCovered,
		functionCoveragePct: functionTotal ? (functionCovered / functionTotal) * 100 : 100,
		blockTotal,
		blockCovered,
		blockCoveragePct: blockTotal ? (blockCovered / blockTotal) * 100 : 100,
	};
}

export function renderTestReport(test: JsonResult): TestReport {
	if (test.skipped)
		return {
			name: test.name,
			failureCount: 0,
			testCount: 0,
			results: [],
			tests: [],
			runTime: test.runTime,
			timeout: test.timeout,
		};

	let failureCount = 0;
	let testCount = 1;

	const results: TestResult[] = test.results.map(r => {
		if (r.success === false) failureCount++;

		return {
			message: r.message,
			failureMessage: r.failureMessage,
			success: r.success,
			data: r.data,
			stack: r.stack,
		};
	});

	const tests = (test.only.length ? test.only : test.tests).map(child => {
		const result = renderTestReport(child);
		failureCount += result.failureCount;
		testCount += result.testCount;
		return result;
	});

	if (results.length === 0 && test.tests.length === 0) {
		failureCount++;
		results.push({ success: false, failureMessage: 'No assertions found' });
	}

	return {
		name: test.name,
		failureCount,
		testCount,
		results,
		tests,
		runTime: test.runTime,
		timeout: test.timeout,
	};
}

export async function generateReport(
	suite: JsonResult,
	v8Coverage?: Coverage,
	options?: ReportOptions,
): Promise<Report> {
	const testReport = renderTestReport(suite);
	if (testReport.testCount === 0) {
		testReport.failureCount = 1;
		testReport.results.push({
			success: false,
			failureMessage: 'No tests matched',
		});
	}
	const coverage =
		v8Coverage && generateCoverageReport(v8Coverage, options);
	return {
		success: testReport.failureCount === 0,
		summary: {
			testTotal: testReport.testCount,
			failureCount: testReport.failureCount,
			coverage: summarizeCoverage(coverage),
		},
		testReport,
		coverage,
	};
}

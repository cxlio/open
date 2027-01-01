#!/usr/bin/env node
import { lstatSync, readlinkSync, realpathSync, statSync } from 'fs';
import { basename, dirname, isAbsolute, resolve, sep } from 'path';
import {
	program,
	parseArgv,
	type Logger,
	type ParametersResult,
} from '@cxl/program';

import { run } from './runner.js';
import { parseGrep } from './grep.js';

import printReportV2 from './report-stdout.js';
import { writeReport, type TestCoverage } from './report.js';

export {
	escapeSpecificationHtml,
	renderSpecificationDocument,
	specificationCss,
	specificationCount,
	specificationFigureSources,
	specificationHeading,
	specificationResults,
	summarizeSpecification,
} from './specification.js';

export type SpecRunnerOptions = Omit<
	ParametersResult<typeof parameters>,
	'failurePage'
> & { readonly failurePage?: number };

export type SpecRunner = Omit<SpecRunnerOptions, '$' | 'grep' | 'concurrency' | 'importmap'> & {
	concurrency?: number;
	entryFile: string;
	additionalEntries?: string[];
	expectedCoverageFiles?: TestCoverage[];
	hardTimeout?: number;
	importmap?: string;
	reportPath: string;
	documentPath?: string;
	benchmarkPolicy?: 'compare' | 'capture' | 'report';
	grep?: RegExp;
	onGeneratedFile?: (path: string) => void;
	sources: Map<string, Output>;
	log: Logger;
};

export interface Output {
	path: string;
	source: string;
}

// CLI parameters prefixed by --
const parameters = {
	concurrency: {
		type: 'string',
		help: 'Browser test slots shared across independent suite files (default: 5).',
	},
	node: {
		type: 'boolean',
		help: 'Run specs using the Node.js runner (no browser).',
	},
	baselinePath: {
		type: 'string',
		help: 'Directory containing baseline files used for comparisons.',
	},
	updateBaselines: {
		help: 'Overwrite baselines with current outputs (updates expected results).',
	},
	ignoreCoverage: { help: 'Skip generating the coverage report.' },
	mjs: { help: 'Treat spec files as ES modules (ESM) when executing.' },
	inspect: { help: 'Enable the Node.js inspector for debugging.' },
	disableSecurity: {
		help: 'Disable browser web security (e.g., CORS) for the browser runner.',
	},
	browserUrl: {
		type: 'string',
		help: 'Initial URL to open in the browser runner.',
	},
	importmap: {
		type: 'string',
		help: 'Inline JSON import map to inject before loading browser suites.',
	},
	vfsRoot: {
		type: 'string',
		help: 'Root directory to serve via the virtual file server.',
	},
	reportPath: {
		type: 'string',
		help: 'Path to write the JSON test report (default: "test-report.json").',
	},
	documentPath: {
		type: 'string',
		help: 'Path to write the static HTML specification (default: "test-report.html").',
	},
	grep: {
		type: 'string',
		help: 'Run only tests whose full name matches the pattern.',
	},
	verbose: {
		help: 'Print detailed test output.',
	},
	failurePage: {
		type: 'string',
		help: 'Page of test failures to print.',
	},
	allFailures: {
		help: 'Print all test failures.',
	},
} as const;

function parseFailurePage(value?: string) {
	if (value === undefined) return;
	const page = Number(value);
	if (!/^\d+$/.test(value) || !Number.isSafeInteger(page) || page < 1)
		throw new Error('--failurePage must be a positive integer.');
	return page;
}

function destination(path: string, depth = 0): string {
	try {
		return realpathSync.native(path);
	} catch (error) {
		if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
			throw error;
	}

	const parent = dirname(path);
	if (parent === path) return resolve(path);
	if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
		if (depth >= 40) throw new Error(`Too many symbolic links: ${path}`);
		const target = readlinkSync(path);
		return destination(isAbsolute(target) ? target : parent + sep + target, depth + 1);
	}
	return resolve(destination(parent, depth), basename(path));
}

function fileIdentity(path: string) {
	const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
	return stat && `${stat.dev}:${stat.ino}`;
}

function validateReportPaths(config: SpecRunner) {
	const report = config.reportPath;
	const document = config.documentPath;
	const entries = [config.entryFile, ...(config.additionalEntries ?? [])];
	for (const normalize of [resolve, destination, fileIdentity] as const) {
		const json = normalize(report);
		const html = document && normalize(document);
		if (json !== undefined && json === html)
			throw new Error(`--reportPath and --documentPath conflict: ${resolve(report)}`);

		for (const entry of entries) {
			const path = normalize(resolve(entry));
			if (path !== undefined && (path === json || path === html)) {
				const option = path === json ? '--reportPath' : '--documentPath';
				throw new Error(`${option} conflicts with suite entry: ${resolve(entry)}`);
			}
		}
	}
}

const start = program({}, async ({ log }) => {
	const { $, concurrency, grep: grepPattern, failurePage, importmap, ...rest } =
		parseArgv(parameters);
	const config: SpecRunner = {
		entryFile: $[0] || './test.js',
		additionalEntries: $.slice(1),
		concurrency: concurrency === undefined ? undefined : Number(concurrency),
		updateBaselines: false,
		ignoreCoverage: false,
		mjs: true,
		node: false,
		log,
		reportPath: 'test-report.json',
		documentPath: 'test-report.html',
		sources: new Map(),
		onGeneratedFile: path => console.log(`generated: ${path}`),
		...rest,
		importmap: rest.node ? undefined : importmap,
		failurePage: parseFailurePage(failurePage),
		grep: parseGrep(grepPattern),
	};

	validateReportPaths(config);
	const report = await run(config);

	printReportV2(report, {
		verbose: !!config.verbose,
		failurePage: config.failurePage,
		allFailures: config.allFailures,
	});
	await writeReport(config.reportPath, report);
	config.onGeneratedFile?.(config.reportPath);

	if (!report.success) {
		process.exitCode = 1;
		log('Tests failed.');
	}
});

export default start;

if (import.meta.main) await start();

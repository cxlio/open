import { dirname, relative, resolve } from 'path';
import { existsSync, utimesSync, writeFileSync } from 'fs';
import { spawn, execSync, type SpawnOptions } from 'child_process';

import {
	colors,
	sh,
	log,
	operation,
	parseArgv,
	type Logger,
} from '@cxl/program';
import { Observable } from '@cxl/rx';
import { getBuildDirectory, readPackage } from './package.js';

export interface Output {
	path: string;
	source: Buffer;
	mtime?: number;
}

export interface BuildConfiguration {
	target?: string;
	outputDir: string;
	tasks: Task[];
}
export type Task = Observable<Output>;
export interface BuildOutputOptions {
	verbose: boolean;
	grep?: string;
}

export interface BuildArtifact {
	path: string;
	size: number;
}

class ReportedBuildError extends Error {}

const AppName = colors.green('build');
export const appLog = log.bind(null, AppName);
export const buildParameters = {
	help: {
		short: 'h',
		type: 'boolean',
		help: 'Show help.',
	},
	verbose: {
		type: 'boolean',
		help: 'Print detailed build output.',
	},
	grep: {
		type: 'string',
		help: 'Run only tests whose full name matches the pattern.',
	},
	updateBaselines: {
		help: 'Capture a timing baseline on the benchmark target instead of comparing.',
	},
	packages: {
		type: 'string',
		help: 'Build comma-separated package directories in one process.',
	},
} as const;

function kb(bytes: number) {
	return (bytes / 1000).toFixed(2) + 'kb';
}

function formatTime(time: bigint) {
	const s = Number(time) / 1e9,
		str = s.toFixed(4) + 's';
	// Color code based on time,
	return s > 0.1 ? (s > 0.5 ? colors.red(str) : colors.yellow(str)) : str;
}

export function buildOutputOptions(
	argv = process.argv.slice(2),
): BuildOutputOptions {
	const options = parseArgv(buildParameters, argv);
	return {
		verbose: !!options.verbose,
		grep: options.grep,
	};
}

export function buildTargets(
	argv = process.argv.slice(2),
	availableTargets?: readonly string[],
) {
	const targets = parseArgv(buildParameters, argv).$;
	if (availableTargets) {
		const available = new Set(availableTargets);
		const unknown = targets.find(target => !available.has(target));
		if (unknown !== undefined) {
			const type = unknown.startsWith('--') ? 'option' : 'target';
			throw new Error(
				`Unknown build ${type} "${unknown}". Available targets: ${[...available].join(', ')}`,
			);
		}
	}
	return targets.includes('audit')
		? ['audit', undefined, ...targets.filter(target => target !== 'audit')]
		: [undefined, ...targets];
}

export function formatArtifactSummary(artifacts: BuildArtifact[]) {
	const total = artifacts.reduce((sum, artifact) => sum + artifact.size, 0);
	const files = artifacts.length === 1 ? 'file' : 'files';
	return `${artifacts.length} ${files}, ${kb(total)}`;
}

export function formatTargetArtifactSummary(
	target: string | undefined,
	artifacts: BuildArtifact[],
) {
	return `${target || 'build'}: ${formatArtifactSummary(artifacts)}`;
}

export function formatBuildError(error: Error | string) {
	if (error instanceof Error) return error.message;
	return error;
}

export async function build(...targets: BuildConfiguration[]) {
	if (!targets.length) throw new Error('Invalid configuration');

	const directory = getBuildDirectory();
	if (directory !== process.cwd()) {
		process.chdir(directory);
	}

	const pkg = await readPackage();
	const options = buildOutputOptions();

	if (options.verbose) appLog(`${pkg.name} ${pkg.version}`);

	try {
		const runTargets = buildTargets(
			process.argv.slice(2),
			targets.flatMap(config =>
				config.target ? [config.target] : [],
			),
		);
		for (const targetId of runTargets) {
			const artifacts: BuildArtifact[] = [];
			for (const target of targets)
				if (target.target === targetId)
					artifacts.push(
						...(await new Build(appLog, target, options).build()),
					);
			if (!options.verbose && artifacts.length)
				console.log(formatTargetArtifactSummary(targetId, artifacts));
		}
	} catch (e) {
		if (!(e instanceof ReportedBuildError))
			console.error(formatBuildError(e instanceof Error ? e : String(e)));
		process.exit(1);
	}
}

export function exec(cmd: string, options?: SpawnOptions) {
	return new Observable<never>(subs => {
		const outputOptions = buildOutputOptions();
		if (outputOptions.verbose) appLog(`sh ${cmd}`);
		operation(sh(cmd, options)).then(
			result => {
				if (outputOptions.verbose) {
					appLog(`sh ${cmd}`, formatTime(result.time));
					if (result.result) console.log(result.result);
				}
				subs.complete();
			},
			e => {
				subs.error(e);
			},
		);
	});
}

export function shell(cmd: string, options: SpawnOptions = {}) {
	return new Observable<Buffer>(subs => {
		const proc = spawn(cmd, [], {
			shell: true,
			...options,
		});
		let output: Buffer | undefined;
		let error: Buffer | undefined;
		proc.stdout?.on(
			'data',
			data =>
				(output = output
					? Buffer.concat([output, Buffer.from(data)])
					: Buffer.from(data)),
		);
		proc.stderr?.on(
			'data',
			data =>
				(error = error
					? Buffer.concat([error, Buffer.from(data)])
					: Buffer.from(data)),
		);
		proc.on('close', code => {
			if (code) subs.error(error || output);
			else {
				if (output) subs.next(output);
				subs.complete();
			}
		});
	});
}

class Build {
	outputDir: string;

	constructor(
		private log: Logger,
		private config: BuildConfiguration,
		private options: BuildOutputOptions,
	) {
		this.outputDir = config.outputDir || '.';
	}

	async build() {
		try {
			const target = this.config.target || '';
			if (this.options.verbose && target) this.log(`target ${target}`);

			execSync(`mkdir -p ${this.outputDir}`);

			const artifacts = (
				await Promise.all(
					this.config.tasks.map(task => this.runTask(task)),
				)
			).flat();
			return artifacts;
		} catch (e) {
			if (this.options.verbose) console.error('build failed:', e);
			else
				console.error(
					`build failed: ${
						e instanceof Error ? formatBuildError(e) : String(e)
					}`,
				);
			throw new ReportedBuildError('build failed');
		}
	}

	private async runTask(task: Task) {
		const artifacts: BuildArtifact[] = [];
		await task.tap(result => {
			const outFile = resolve(this.outputDir, result.path);
			const source = result.source;
			const outputDir = dirname(outFile);
			if (!existsSync(outputDir)) execSync(`mkdir -p ${outputDir}`);
			writeFileSync(outFile, source);
			if (result.mtime) utimesSync(outFile, result.mtime, result.mtime);

			const printPath = relative(process.cwd(), outFile);
			artifacts.push({ path: printPath, size: source.length });
			if (this.options.verbose) this.log(`${printPath} ${kb(source.length)}`);
		});
		return artifacts;
	}
}

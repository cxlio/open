import { TargetType } from 'puppeteer';
import type {
	Browser,
	Page,
	HTTPRequest,
	CDPSession,
	Protocol,
} from 'puppeteer';
import * as puppeteer from 'puppeteer';
import { spawn, type ChildProcess } from 'child_process';
import { randomUUID } from 'crypto';
import { lstatSync, readdirSync, realpathSync } from 'fs';
import { readFile, writeFile, mkdir, mkdtemp, rename, rm } from 'fs/promises';
import { basename, dirname, isAbsolute, resolve, relative, join, extname, sep } from 'path';
import { tmpdir } from 'os';
import { resolveImport } from './resolve.js';
import {
	createBenchmarkEnvironment,
	getHostBenchmarkInstrumentation,
	processBenchmarks,
} from './benchmark.js';
import type { BenchmarkEnvironment } from './benchmark.js';

import type {
	FigureData,
	RunnerActionTarget,
	RunnerCommand,
	Result,
	JsonResult,
} from '@cxl/spec';
import type { SpecRunner } from './index.js';
import type { PNG } from 'pngjs';

import { generateReport, type TestCoverage } from './report.js';
import { mergeScriptFunctions } from './coverage.js';
import { writeSpecificationDocument } from './specification-file.js';

const contentTypes: Record<string, string> = {
	'.avif': 'image/avif',
	'.css': 'text/css',
	'.gif': 'image/gif',
	'.html': 'text/html',
	'.ico': 'image/x-icon',
	'.jpeg': 'image/jpeg',
	'.jpg': 'image/jpeg',
	'.js': 'text/javascript',
	'.json': 'application/json',
	'.map': 'application/json',
	'.mjs': 'text/javascript',
	'.png': 'image/png',
	'.svg': 'image/svg+xml',
	'.text': 'text/plain',
	'.txt': 'text/plain',
	'.wasm': 'application/wasm',
	'.webp': 'image/webp',
	'.woff': 'font/woff',
	'.woff2': 'font/woff2',
};

interface HTMLElement {
	activeElement: HTMLElement | null;
	innerHTML: string;
	style: { zIndex: string };
	getRootNode(): HTMLElement | null;
	blur(): void;
}

type ProxyCommand = Extract<
	RunnerCommand,
	{ type: 'proxy' | 'proxyService' }
>;

interface ProxyRegistration {
	registrationId: number;
	ownerId: number;
	route: string;
	target: string;
	active: boolean;
	child?: ChildProcess;
	command?: string;
	args?: readonly string[];
	stdout: string;
	stderr: string;
	stdioClosed?: boolean;
	stopping: boolean;
	failureReason?: string;
}

const proxyOutputLimit = 64 * 1024;
const proxyShutdownTimeout = 1000;
const coverageStartupTimeout = 2000;

function appendProxyOutput(output: string, data: Buffer) {
	return `${output}${data.toString()}`.slice(-proxyOutputLimit);
}

function waitForChildEvent(child: ChildProcess, event: 'exit' | 'close') {
	return new Promise<boolean>(resolve => {
		const onEvent = () => {
			clearTimeout(timeoutId);
			resolve(true);
		};
		const timeoutId = setTimeout(() => {
			child.off(event, onEvent);
			resolve(false);
		}, proxyShutdownTimeout);
		child.once(event, onEvent);
	});
}

function waitForExit(child: ChildProcess) {
	return child.exitCode !== null || child.signalCode !== null
		? Promise.resolve(true)
		: waitForChildEvent(child, 'exit');
}

function proxyFailure(registration: ProxyRegistration, reason: string) {
	const command = registration.command
		? `\ncommand: ${JSON.stringify([
				registration.command,
				...(registration.args ?? []),
			])}`
		: '';
	const stdout = registration.stdout
		? `\nstdout:\n${registration.stdout}`
		: '';
	const stderr = registration.stderr
		? `\nstderr:\n${registration.stderr}`
		: '';
	return `${reason}${command}${stdout}${stderr}`;
}

export class ProxyManager {
	private registrations = new Map<number, ProxyRegistration>();
	private routes = new Map<string, ProxyRegistration>();

	constructor(private log: (message: string) => void) {}

	async register(command: ProxyCommand): Promise<Result> {
		const existing = this.routes.get(command.route);
		if (existing)
			return {
				success: false,
				failureMessage: `Proxy route "${command.route}" is already owned by test ${existing.ownerId}.`,
			};

		const registration: ProxyRegistration = {
			registrationId: command.registrationId,
			ownerId: command.ownerId,
			route: command.route,
			target:
				command.type === 'proxyService'
					? command.server.target
					: command.target,
			active: false,
			stdout: '',
			stderr: '',
			stopping: false,
		};
		this.registrations.set(command.registrationId, registration);
		this.routes.set(command.route, registration);

		if (command.type === 'proxyService') {
			registration.command = command.server.command;
			registration.args = command.server.args;
			try {
				await this.spawn(registration);
			} catch (error) {
				this.delete(registration);
				await this.stop(registration);
				return {
					success: false,
					failureMessage: proxyFailure(
						registration,
						`Could not start proxy service: ${String(error)}`,
					),
				};
			}
		}

		registration.active = true;
		return { success: true, failureMessage: 'Proxy' };
	}

	async release(registrationId: number): Promise<Result> {
		const registration = this.registrations.get(registrationId);
		if (!registration) return { success: true, failureMessage: 'Proxy' };
		this.delete(registration);
		const failureReason = registration.failureReason;
		try {
			await this.stop(registration);
		} catch (error) {
			return {
				success: false,
				failureMessage: proxyFailure(
					registration,
					`Could not stop proxy service: ${String(error)}`,
				),
			};
		}
		if (!failureReason) return { success: true, failureMessage: 'Proxy' };

		const child = registration.child;
		if (
			child &&
			!registration.stdioClosed &&
			!(await waitForChildEvent(child, 'close'))
		) {
			child.stdout?.destroy();
			child.stderr?.destroy();
		}
		return {
			success: false,
			failureMessage: proxyFailure(registration, failureReason),
		};
	}

	find(pathname: string): [string, string] | undefined {
		let result: [string, string] | undefined;
		for (const [route, registration] of this.routes) {
			if (
				registration.active &&
				(pathname === route ||
					pathname.startsWith(
						route.endsWith('/') ? route : `${route}/`,
					)) &&
				(!result || route.length > result[0].length)
			)
				result = [route, registration.target];
		}
		return result;
	}

	async close() {
		const results = await Promise.all(
			[...this.registrations.values()].map(registration =>
				this.release(registration.registrationId),
			),
		);
		for (const result of results) {
			if (!result.success) this.log(result.failureMessage);
		}
	}

	private async spawn(registration: ProxyRegistration) {
		const child = spawn(registration.command ?? '', [
			...(registration.args ?? []),
		], {
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		registration.child = child;
		child.stdout.on('data', (data: Buffer) => {
			registration.stdout = appendProxyOutput(registration.stdout, data);
		});
		child.stderr.on('data', (data: Buffer) => {
			registration.stderr = appendProxyOutput(registration.stderr, data);
		});
		child.once('close', () => {
			registration.stdioClosed = true;
		});
		child.on('exit', (code, signal) => {
			if (!registration.stopping)
				registration.failureReason = `Proxy service exited unexpectedly (${signal ? `signal ${signal}` : `code ${code}`}).`;
		});
		child.on('error', error => {
			if (!registration.stopping)
				registration.failureReason = `Proxy service failed: ${String(error)}`;
		});
		await new Promise<void>((resolve, reject) => {
			const onSpawn = () => {
				child.off('error', onError);
				resolve();
			};
			const onError = (error: Error) => {
				child.off('spawn', onSpawn);
				reject(error);
			};
			child.once('spawn', onSpawn);
			child.once('error', onError);
		});
	}

	private delete(registration: ProxyRegistration) {
		this.registrations.delete(registration.registrationId);
		if (this.routes.get(registration.route) === registration)
			this.routes.delete(registration.route);
	}

	private async stop(registration: ProxyRegistration) {
		const child = registration.child;
		if (
			!child?.pid ||
			child.exitCode !== null ||
			child.signalCode !== null
		)
			return;
		registration.stopping = true;
		child.kill('SIGTERM');
		if (await waitForExit(child)) return;
		child.kill('SIGKILL');
		if (!(await waitForExit(child)))
			throw new Error(`Process ${child.pid} did not exit.`);
	}
}

export async function startCoverage(session: CDPSession) {
	try {
		await session.send('Profiler.enable', undefined, {
			timeout: coverageStartupTimeout,
		});
		await session.send('Profiler.startPreciseCoverage', {
			callCount: true,
			detailed: true,
		}, { timeout: coverageStartupTimeout });
	} catch (error) {
		void session.send('Profiler.disable').catch(() => undefined);
		throw error;
	}
}

async function handleConsole(msg: puppeteer.ConsoleMessage, app: SpecRunner) {
	const type = msg.type();
	const { url, lineNumber } = msg.location();
	const lineText = lineNumber !== undefined ? ` (${lineNumber})` : '';
	app.log(`console ${type}: ${url}${lineText}`);
	for (const arg of msg.args())
		try {
			app.log(
				await arg.evaluate(v => {
					if (v instanceof Error) {
						return { message: v.message, stack: v.stack };
					}

					return JSON.stringify(v, null, 2);
				}),
			);
		} catch {
			app.log(arg.toString());
		}
}

function press(element: { press(key: string): Promise<void> }, key: string) {
	return element.press(key);
}

function keyboardEvent(
	keyboard: {
		down(key: string): Promise<void>;
		up(key: string): Promise<void>;
	},
	type: 'keyDown' | 'keyUp',
	key: string,
) {
	return keyboard[type === 'keyDown' ? 'down' : 'up'](key);
}

async function getBenchmarkEnvironment(
	browser: Browser,
	profile: string,
): Promise<BenchmarkEnvironment> {
	const session = await browser.target().createCDPSession();
	try {
		const { gpu } = await session.send('SystemInfo.getInfo');
		return createBenchmarkEnvironment(
			await browser.version(),
			gpu.devices[0]?.deviceString ?? '',
			profile,
		);
	} finally {
		await session.detach();
	}
}

interface FigureDeadlines {
	signal?: AbortSignal;
	watchdog: number;
	stalled: number;
}

interface PagePool {
	multipleEntries: boolean;
	results: JsonResult[];
	outputs: Map<string, Set<string>>;
	figureDeadlines?: FigureDeadlines;
	next(): [number, string] | undefined;
	snapshot(page: Page, session: CDPSession): Promise<void>;
}

async function runPage(
	app: SpecRunner,
	page: Page,
	proxies: ProxyManager,
	server: ReturnType<typeof virtualFileServer>,
	concurrency: number,
	pool: PagePool,
) {
	const { outputs, figureDeadlines } = pool;
	const heldKeys = new Set<string>();
	const figureCaptures = new Map<string, { controller: AbortController; done: Promise<Result> }>();
	let networkStalled = false;
	let fontCutoffReached = false;
	const networkDeadlineError = 'Figure network did not become idle before the runner deadline';
	const fontDeadlineError = 'Figure fonts did not become ready before the runner deadline';
	async function element(target: RunnerActionTarget) {
		if (typeof target === 'string') {
			const handle = await page.$(target);
			if (!handle)
				throw new Error(`Element for selector "${target}" not found.`);
			return handle;
		}
		const handle = await page.evaluateHandle(token => {
			const element = globalThis.__cxlShadowActionTargets?.get(token);
			return element?.isConnected ? element : null;
		}, target);
		const actionElement = handle.asElement();
		if (actionElement) return actionElement;
		await handle.dispose();
		throw new Error('Shadow action element not found.');
	}

	async function waitForFigureNetworkIdle(signal: AbortSignal) {
		const idleTime = 120;
		const defaultTimeout = 5000;
		let timeout = defaultTimeout;
		if (figureDeadlines) {
			const now = performance.now();
			const remaining = figureDeadlines.watchdog - now;
			const waitBudget = networkStalled
				? figureDeadlines.stalled - now
				: remaining - Math.min(1000, remaining / 4);
			timeout = Math.min(defaultTimeout, Math.floor(waitBudget));
		}
		if (timeout > 0) {
			try {
				signal.throwIfAborted();
				await page.waitForNetworkIdle({ idleTime, timeout, signal });
				return;
			} catch (error) {
				const timedOut = error instanceof puppeteer.TimeoutError;
				if (!networkStalled && figureDeadlines && (signal.aborted || timedOut)) {
					networkStalled = true;
					void page.waitForNetworkIdle({ idleTime, timeout: 0 }).then(
						() => { networkStalled = false; },
						() => undefined,
					);
				}
				if (!timedOut || timeout === defaultTimeout) throw error;
			}
		}
		throw new Error(networkDeadlineError);
	}

	async function waitForFigureReady(signal: AbortSignal) {
		await waitForFigureNetworkIdle(signal);
		signal.throwIfAborted();
		const remaining = figureDeadlines && figureDeadlines.watchdog - performance.now();
		const budget = remaining === undefined
			? undefined
			: Math.floor(remaining - Math.min(1000, remaining / 2));
		if (budget === undefined || budget > 0) {
			const timeout = budget === undefined
				? undefined
				: Math.min(page.getDefaultTimeout(), budget);
			try {
				await page.waitForFunction('document.fonts?.ready', { timeout, signal });
				return;
			} catch (error) {
				if (budget === undefined || timeout !== budget || !(error instanceof puppeteer.TimeoutError))
					throw error;
			}
		}
		fontCutoffReached = true;
		throw new Error(fontDeadlineError);
	}

	async function figureFailure() {
		if (networkStalled && figureDeadlines && performance.now() >= figureDeadlines.stalled)
			return `Error: ${networkDeadlineError}`;
		if (fontCutoffReached)
			return page.evaluate("document.fonts.status === 'loading'").then(
				loading => {
					if (loading) return `Error: ${fontDeadlineError}`;
					fontCutoffReached = false;
					return undefined;
				},
				error => String(error) || 'Unknown Error',
			);
		return undefined;
	}

	async function figure(cmd: FigureData) {
		const failureMessage = await figureFailure();
		if (failureMessage) return { success: false, failureMessage };
		if (figureCaptures.size)
			return { success: false, failureMessage: 'Another figure capture is still in progress' };
		const controller = new AbortController();
		const done = processFigure(
			cmd, app, controller.signal,
			() => screenshot(page, cmd.domId, cmd.html, controller.signal, waitForFigureReady),
			outputs,
		);
		figureCaptures.set(cmd.domId, { controller, done });
		try {
			return await done;
		} catch (error) {
			return {
				success: false,
				failureMessage: String(error) || 'Unknown Error',
			};
		} finally {
			figureCaptures.delete(cmd.domId);
		}
	}

	async function cxlRunner(cmd: RunnerCommand): Promise<Result> {
		const type = cmd.type;
		if (type === 'figure') {
			const { scheduled, ...data } = cmd;
			if (!scheduled)
				return {
					success: false,
					failureMessage: 'Figure capture requires a scheduler-aware @cxl/spec',
				};
			return figure(data);
		} else if (type === 'figurePrepare') {
			const failure = await figureFailure();
			return { success: !failure, failureMessage: failure ?? '' };
		} else if (type === 'figureCancel') {
			figureCaptures.get(cmd.domId)?.controller.abort();
			return { success: true, failureMessage: 'Figure cancelled' };
		} else if (type === 'hover' || type === 'tap' || type === 'click') {
			await using el = await element(cmd.element);
			await el[type]();
		} else if (type === 'type' || type === 'press') {
			await using el = await element(cmd.element);
			if (type === 'type') await el.type(cmd.value);
			else await press(el, cmd.value);
		} else if (type === 'keyDown' || type === 'keyUp') {
			await using el = await element(cmd.element);
			await el.focus();
			await keyboardEvent(page.keyboard, type, cmd.value);
			if (type === 'keyDown') heldKeys.add(cmd.value);
			else heldKeys.delete(cmd.value);
		} else if (type === 'drag') {
			await using el = await element(cmd.element);
			await using target = await element(cmd.target);
			await target.drop(el);
		} else if (type === 'testElement') {
			return { success: true, failureMessage: 'testElement supported' };
		} else if (type === 'proxy' || type === 'proxyService') {
			return proxies.register(cmd);
		} else if (type === 'proxyRelease') {
			return proxies.release(cmd.registrationId);
		} else if (type === 'concurrency') {
			return {
				success: true,
				failureMessage: 'Concurrency',
				queueFigures: true,
				concurrency,
			};
		} else {
			return {
				success: false,
				failureMessage: `Feature not supported: ${type}`,
			};
		}

		return { success: true, failureMessage: 'Element' };
	}

	const pageError: Result[] = [];
	page.on('console', msg => {
		if (app.verbose)
			handleConsole(msg, app).catch(e => console.error(e));
	});
	page.on('pageerror', msg => {
		app.log(msg);
		pageError.push({ success: false, failureMessage: String(msg) });
	});
	page.on('requestfailed', req => {
		app.log(
			`requestfailed: ${req.method()} ${req.url()} ${
				req.failure()?.errorText
			}`,
		);
	});

	await page.exposeFunction('__cxlRunner', cxlRunner);
	if (app.browserUrl) await page.goto(app.browserUrl);
	const session = await page.createCDPSession();
	if (pool.multipleEntries) {
		await session.send('Emulation.setFocusEmulationEnabled', { enabled: true });
	} else await page.bringToFront();
	await page.setRequestInterception(true);
	interceptPage(page, app, server);

	let reused = false;
	for (let job = pool.next(); job; job = pool.next()) {
		if (reused) {
			for (const key of heldKeys) await keyboardEvent(page.keyboard, 'keyUp', key);
			heldKeys.clear();
			await session.send('Storage.clearDataForOrigin', {
				origin: 'https://cxl-tester',
				storageTypes: 'all',
			});
			await page.evaluate('sessionStorage.clear()');
		}
		reused = true;
		const [index, entry] = job;
		const entryFile = app.vfsRoot
			? `./${relative(app.vfsRoot, entry)}`
			: entry;
		networkStalled = fontCutoffReached = false;
		try {
			if (!app.ignoreCoverage) await startCoverage(session);
			const suite = await mjsRunner(page, app, entryFile);
			if (!app.ignoreCoverage) await pool.snapshot(page, session);
			suite.results.push(...pageError.splice(0));
			pool.results[index] = suite;
		} finally {
			for (const capture of figureCaptures.values()) {
				capture.controller.abort();
				await Promise.allSettled([capture.done]);
			}
			await proxies.close();
		}
	}
}

async function runPages(
	app: SpecRunner,
	browser: Browser,
	entries: string[],
	concurrency: number,
	figureDeadlines?: FigureDeadlines,
) {
	const start = performance.now();
	const count = Math.min(entries.length, concurrency);
	const results: JsonResult[] = [];
	const multipleEntries = entries.length > 1;
	const outputs = new Map<string, Set<string>>();
	const cleanup: (() => Promise<void>)[] = [];
	const servers = new Map<string | undefined, ReturnType<typeof virtualFileServer>>();
	const jobs = entries.entries();
	let stopped = false;
	function next() {
		figureDeadlines?.signal?.throwIfAborted();
		if (!stopped) return jobs.next().value;
	}
	try {
		const workers = await interceptWorkers(
			browser, app, servers, cleanup,
		);
		const pool: PagePool = { multipleEntries, outputs, next, results, snapshot: workers.snapshot, figureDeadlines };
		const pages = await Promise.all(
			Array.from({ length: count }, async () => {
				const context = count === 1
					? browser.defaultBrowserContext()
					: await browser.createBrowserContext();
				return context.newPage();
			}),
		);
		const running = pages.map((page, index) => {
			const proxies = new ProxyManager(message => app.log(message));
			const server = virtualFileServer(app, proxies);
			servers.set(page.browserContext().id, server);
			const slots = Math.floor(concurrency / count) + Number(index < concurrency % count);
			return runPage(app, page, proxies, server, slots, pool);
		});
		try {
			await Promise.all(running);
		} catch (error) {
			stopped = true;
			await Promise.allSettled(pages.map(page => page.close()));
			await Promise.allSettled(running);
			throw error;
		}
		await workers.drain();
		const coverage = app.ignoreCoverage
			? undefined
			: generateCoverage([await workers.collect()], app);
		const first = results[0];
		if (!first) throw new Error('No suite results.');
		const suite = multipleEntries ? {
			name: 'Browser suites',
			tests: results.filter(test => !test.skipped),
			only: [],
			results: [],
			skipped: results.every(test => test.skipped),
			timeout: app.hardTimeout ?? 60000,
			runTime: performance.now() - start,
		} : first;
		return { suite, coverage };
	} finally {
		await Promise.all(cleanup.map(fn => fn()));
	}
}

interface VirtualRequest {
	url: string;
	method: string;
	headers: Record<string, string>;
	body?: string;
}

interface VirtualResponse {
	status: number;
	headers?: Record<string, string>;
	body?: Buffer | string;
}

function virtualFileServer(app: SpecRunner, proxies?: ProxyManager) {
	const cwd = app.vfsRoot ? resolve(app.vfsRoot) : process.cwd();

	if (app.verbose && app.vfsRoot)
		app.log(`vfsRoot: ${cwd} (cwd: ${process.cwd()})`);

	function findRequestPath(path: string) {
		try {
			const mod = path.slice(1);
			const result = resolveImport(mod, `${cwd}/`);
			if (result) {
				return relative(cwd, result);
			}
		} catch (e) {
			console.log(e);
		}
		return path;
	}

	async function proxyRequest(
		req: VirtualRequest,
		url: URL,
		route: string,
		target: string,
	) {
		const targetUrl = new URL(target);
		const suffix = url.pathname.slice(route.length);
		targetUrl.pathname = suffix
			? `${targetUrl.pathname.replace(/\/$/, '')}/${suffix.replace(
					/^\//,
					'',
				)}`
			: targetUrl.pathname;
		targetUrl.search = url.search;

		const headers = { ...req.headers };
		delete headers.host;
		delete headers.origin;
		delete headers['content-length'];

		const response = await fetch(targetUrl, {
			method: req.method,
			headers,
			body:
				req.method === 'GET' || req.method === 'HEAD'
					? undefined
					: req.body,
			redirect: 'manual',
		});

		return {
			status: response.status,
			headers: Object.fromEntries(response.headers.entries()),
			body: Buffer.from(await response.arrayBuffer()),
		};
	}

	return async (req: VirtualRequest): Promise<VirtualResponse | undefined> => {
		const url = new URL(req.url);
		if (url.hostname !== 'cxl-tester') return;

		const proxy = proxies?.find(url.pathname);
		if (proxy) return proxyRequest(req, url, proxy[0], proxy[1]);

		if (req.method !== 'GET') return;

		if (url.pathname === '/' || url.pathname === '/favicon.ico')
			return { status: 200, body: '' };

		const pathname = findRequestPath(url.pathname);
		if (pathname !== url.pathname)
			return {
				status: 301,
				headers: { location: '/' + pathname },
			};

		const body = await readFile(join(cwd, pathname));
		const ext = extname(pathname).toLowerCase();
		if (ext === '.js' && !app.sources.has(url.href))
			app.sources.set(url.href, {
				path: pathname,
				source: body.toString('utf8'),
			});

		return {
			status: 200,
			headers: {
				'content-type': contentTypes[ext] ?? 'application/octet-stream',
			},
			body,
		};
	};
}

function interceptPage(
	page: Page,
	app: SpecRunner,
	server: ReturnType<typeof virtualFileServer>,
) {
	async function onRequest(req: HTTPRequest) {
		try {
			const method = req.method();
			const response = await server({
				url: req.url(),
				method,
				headers: req.headers(),
				body:
					method === 'GET' || method === 'HEAD'
						? undefined
						: await req.fetchPostData(),
			});
			if (response) await req.respond(response);
			else await req.continue();
		} catch (error) {
			app.log(`Error handling request ${req.method()} ${req.url()}`);
			console.error(error);
			await req.respond({ status: 500 });
		}
	}

	page.on('request', req => {
		onRequest(req).catch(e => console.error(e));
	});
}

function isAutoAttachRequest<T>(
	method: string,
	params: T,
): params is T & Protocol.Target.SetAutoAttachRequest {
	return method === 'Target.setAutoAttach' && params !== undefined;
}

async function excludePuppeteerWorkers(session: CDPSession) {
	const connection = session.connection();
	if (!connection)
		throw new Error('Worker interception requires a CDP connection.');
	const exclude = [
		{ type: TargetType.SERVICE_WORKER, exclude: true },
		{ type: TargetType.SHARED_WORKER, exclude: true },
	];
	connection.on('sessionattached', child => {
		const send = child.send.bind(child);
		child.send = (method, params, options) =>
			send(
				method,
				isAutoAttachRequest(method, params) &&
					params.autoAttach &&
					params.filter
					? {
							...params,
							filter: [...exclude, ...params.filter],
						}
					: params,
				options,
			);
	});
	await connection.send('Target.setAutoAttach', {
		autoAttach: true,
		waitForDebuggerOnStart: true,
		flatten: true,
		filter: [{ type: 'page', exclude: true }, ...exclude, {}],
	});
}

async function interceptWorkers(
	browser: Browser,
	app: SpecRunner,
	servers: Map<string | undefined, ReturnType<typeof virtualFileServer>>,
	coverageCleanup: (() => Promise<void>)[],
) {
	const staticServer = virtualFileServer(app);
	const pending = new Set<Promise<void>>();
	const targets = new Map<CDPSession, Protocol.Target.TargetInfo>();
	const workerSessions = new Map<CDPSession, string | undefined>();
	const snapshots: Protocol.Profiler.ScriptCoverage[] = [];

	async function sampleWorker(session: CDPSession, final = false) {
		try {
			const { result } = await session.send(
				'Profiler.takePreciseCoverage',
				undefined,
				final ? undefined : { timeout: coverageStartupTimeout },
			);
			snapshots.push(...result);
			if (final) await stopCoverage(session);
		} catch (error) {
			if (!session.detached) throw error;
		}
	}
	function track(promise: Promise<void>) {
		pending.add(promise);
		void promise.then(
			() => pending.delete(promise),
			() => undefined,
		);
	}

	async function onRequest(
		contextId: string | undefined,
		session: CDPSession,
		event: Protocol.Fetch.RequestPausedEvent,
	) {
		try {
			const server = servers.get(contextId) ?? servers.get(undefined) ?? staticServer;
			const response = await server({
				url: event.request.url,
				method: event.request.method,
				headers: event.request.headers,
				body:
					event.request.method !== 'GET' &&
					event.request.method !== 'HEAD' &&
					event.request.postDataEntries
					? Buffer.concat(
							event.request.postDataEntries.map(entry =>
								Buffer.from(entry.bytes ?? '', 'base64'),
							),
						).toString()
					: undefined,
			});
			if (!response)
				return session.send('Fetch.continueRequest', {
					requestId: event.requestId,
				});
			await session.send('Fetch.fulfillRequest', {
				requestId: event.requestId,
				responseCode: response.status,
				responseHeaders: Object.entries(response.headers ?? {}).map(
					([name, value]) => ({ name, value }),
				),
				body:
					response.body === undefined
						? undefined
						: Buffer.from(response.body).toString('base64'),
			});
		} catch (error) {
			app.log(
				`Error handling request ${event.request.method} ${event.request.url}`,
			);
			console.error(error);
			await session.send('Fetch.fulfillRequest', {
				requestId: event.requestId,
				responseCode: 500,
			});
		}
	}

	async function configure(
		session: CDPSession,
		contextId: string | undefined,
	) {
		try {
			session.on('Fetch.requestPaused', event => {
				onRequest(contextId, session, event).catch(error => console.error(error));
			});
			await session.send('Fetch.enable', {
				patterns: [{ urlPattern: 'https://cxl-tester/*' }],
			});
			if (!app.ignoreCoverage) {
				await startCoverage(session);
				for (const [worker, id] of workerSessions)
					if (id === contextId) await sampleWorker(worker);
				if (!session.detached) workerSessions.set(session, contextId);
			}
		} catch (error) {
			void session
				.send('Runtime.runIfWaitingForDebugger')
				.catch(() => undefined);
			throw error;
		}
		await session.send('Runtime.runIfWaitingForDebugger');
	}

	const browserSession = await browser.target().createCDPSession();
	coverageCleanup.push(async () => {
		if (!browserSession.detached) await browserSession.detach();
	});
	await excludePuppeteerWorkers(browserSession);
	browserSession.on('Target.attachedToTarget', ({ sessionId, targetInfo }) => {
		const session = browserSession.connection()?.session(sessionId);
		if (!session) return;
		const contextId = targetInfo.browserContextId;
		targets.set(session, targetInfo);
		track(
			configure(session, contextId).catch(error => {
				if (!session.detached) throw error;
			}),
		);
	});
	browserSession.on('sessiondetached', session => {
		targets.delete(session);
		workerSessions.delete(session);
	});
	browserSession.on('Fetch.requestPaused', event => {
		const target = targets.values().find(info => info.targetId === event.frameId);
		onRequest(target?.browserContextId, browserSession, event).catch(error =>
			console.error(error),
		);
	});
	await browserSession.send('Fetch.enable', {
		patterns: [{ urlPattern: 'https://cxl-tester/*' }],
	});
	await browserSession.send('Target.setAutoAttach', {
		autoAttach: true,
		waitForDebuggerOnStart: true,
		flatten: true,
		filter: [{ type: TargetType.SERVICE_WORKER }, { type: TargetType.SHARED_WORKER }],
	});
	async function drain() {
		while (pending.size) await Promise.all(pending);
	}
	async function collect() {
		await Promise.all(
			[...workerSessions.keys()].map(worker => sampleWorker(worker, true)),
		);
		return snapshots;
	}
	async function snapshot(page: Page, session: CDPSession) {
		const result = await collectCoverage(session);
		snapshots.push(...result);
		for (const [worker, contextId] of workerSessions)
			if (!page.browserContext().id || contextId === page.browserContext().id)
				await sampleWorker(worker);
	}
	return { drain, collect, snapshot };
}

async function mjsRunner(page: Page, app: SpecRunner, entry: string) {
	await page.goto('https://cxl-tester');

	await page.setContent(`<base href="https://cxl-tester/${entry}">`);

	if (app.importmap) {
		await page.addScriptTag({
			type: 'importmap',
			content: app.importmap,
		});
	}

	return await page.evaluate(
		async ({
			entry,
			grepSource,
			grepFlags,
		}: {
			entry: string;
			grepSource?: string;
			grepFlags?: string;
		}) => {
			const mod: {
				default: {
					run(grep?: RegExp): Promise<unknown>;
					toJSON(): JsonResult;
				};
			} = await import(entry);
			const r = mod.default;
			const grep = grepSource
				? new RegExp(grepSource, grepFlags)
				: undefined;
			await r.run(grep);
			return r.toJSON();
		},
		{
			entry: `./${basename(entry)}`,
			grepSource: app.grep?.source,
			grepFlags: app.grep?.flags,
		},
	);
}

function generateCoverage(
	batches: readonly Protocol.Profiler.ScriptCoverage[][],
	app: SpecRunner,
): TestCoverage[] {
	const scripts = new Map<string, Protocol.Profiler.ScriptCoverage[]>();

	for (const batch of batches)
		for (const entry of batch) {
			const source = app.sources.get(entry.url);
			if (!source) continue;
			const matches = scripts.get(source.path);
			if (matches) matches.push(entry);
			else scripts.set(source.path, [entry]);
		}

	return Array.from(scripts, ([url, entries]) => ({
		url,
		functions:
			entries.length === 1 && entries[0]
				? entries[0].functions
				: mergeScriptFunctions(entries),
	})).sort((a, b) => a.url.localeCompare(b.url));
}

async function stopCoverage(session: CDPSession) {
	try {
		await session.send('Profiler.stopPreciseCoverage');
	} finally {
		await session.send('Profiler.disable');
	}
}

export async function collectCoverage(session: CDPSession) {
	let result: Protocol.Profiler.TakePreciseCoverageResponse;
	try {
		result = await session.send('Profiler.takePreciseCoverage');
	} catch (error) {
		await stopCoverage(session).catch(() => undefined);
		throw error;
	}
	await stopCoverage(session);
	return result.result;
}

async function parsePNG(buffer: Uint8Array) {
	const PNG = (await import('pngjs')).PNG;
	return new Promise<PNG>((resolve, reject) => {
		const png = new PNG();
		png.parse(Buffer.from(buffer), (e: Error | undefined, self) => {
			if (e) reject(e);
			else resolve(self);
		});
	});
}

async function screenshot(
	page: Page,
	domId: string,
	html: string,
	signal: AbortSignal,
	waitForReady: (signal: AbortSignal) => Promise<void>,
) {
	const id = `#${domId}`;
	await page.$eval(
		id,
		(el: HTMLElement, html: string) => {
			el.innerHTML = html;
			el.style.zIndex = '10';
			el.getRootNode()?.activeElement?.blur();
		},
		html,
	);
	await waitForReady(signal);
	signal.throwIfAborted();
	await page.mouse.move(350, -100);
	const el = await page.$(id);
	signal.throwIfAborted();
	const buffer = await el?.screenshot({ type: 'png', encoding: 'binary' });
	if (!ArrayBuffer.isView(buffer))
		throw new Error('Invalid value returned by screenshot()');
	return buffer;
}

function canonicalRoot(path: string): string {
	if (lstatSync(path, { throwIfNoEntry: false })) return realpathSync(path);
	return join(canonicalRoot(dirname(path)), basename(path));
}

function referencePath(root: string, name: string) {
	const parts = name.split(/[\\/]/);
	if (parts.includes('..')) throw Error('Unsafe figure path: ' + name);
	let path = root;
	for (const part of join(name + '.png').split(sep)) {
		path = join(path, part);
		if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink())
			throw Error('Unsafe figure symlink: ' + path);
	}
	return path;
}

function caseSensitiveDestination(path: string) {
	let dir = dirname(path);
	while (!lstatSync(dir, { throwIfNoEntry: false })) dir = dirname(dir);
	const name = readdirSync(dir).find(entry => /[a-z]/i.test(entry));
	if (!name) return false;
	const variant = name.replace(/[a-z]/i, c => c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase());
	const entry = lstatSync(join(dir, name));
	const alias = lstatSync(join(dir, variant), { throwIfNoEntry: false });
	return alias?.ino !== entry.ino || alias.dev !== entry.dev;
}

function outsideRoot(root: string, path: string) {
	const fromRoot = relative(root.normalize().toLowerCase(), path.normalize().toLowerCase());
	return fromRoot === '..' || fromRoot.startsWith('..' + sep) || isAbsolute(fromRoot);
}

async function saveActual(root: string, name: string, buffer: Uint8Array) {
	const preferred = join('spec', name + '.png');
	for (const file of [preferred, join('spec-actual', randomUUID() + '.png')]) {
		const folder = dirname(file);
		if (dirname(folder) !== '.') continue;
		const existing = lstatSync(folder, { throwIfNoEntry: false });
		if (existing && !existing.isDirectory()) continue;
		const dir = canonicalRoot(resolve(folder));
		if (!outsideRoot(root, dir) || !outsideRoot(dir, root)) continue;
		await mkdir(folder, { recursive: true });
		try {
			await writeFile(file, buffer, { flag: 'wx' });
			return file;
		} catch (error) {
			if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
		}
	}
	throw Error('Cannot isolate screenshots from ' + root);
}

async function approveFigure(path: string, buffer: Uint8Array) {
	await mkdir(dirname(path), { recursive: true });
	const temp = join(dirname(path), randomUUID() + '.tmp');
	await writeFile(temp, buffer, { flag: 'wx' });
	try {
		await rename(temp, path);
	} finally {
		await rm(temp, { force: true });
	}
}

export async function processFigure(
	data: FigureData,
	app: SpecRunner,
	signal: AbortSignal,
	capture: () => Promise<Uint8Array>,
	outputs?: Map<string, Set<string>>,
): Promise<Result> {
	const { name } = data;
	const root = app.baselinePath === undefined ? undefined : canonicalRoot(resolve(app.baselinePath));
	const baseline = root ? referencePath(root, name) : join('spec', name + '.png');
	data.baseline = baseline;
	if (outputs) {
		const path = resolve(baseline);
		const folded = path.normalize().toLowerCase();
		const targets = outputs.get(folded);
		if (!targets) outputs.set(folded, new Set([path]));
		else if (targets.has(path) || !caseSensitiveDestination(path))
			return { success: false, failureMessage: 'Duplicate figure output: ' + path };
		else targets.add(path);
	}
	const buffer = await capture();
	signal.throwIfAborted();
	if (root) data.actual = await saveActual(root, name, buffer);
	else {
		data.actual = baseline;
		await mkdir('spec', { recursive: true });
		await writeFile(baseline, buffer);
	}
	app.onGeneratedFile?.(data.actual);

	if (root && app.updateBaselines) {
		await approveFigure(baseline, buffer);
		app.onGeneratedFile?.(baseline);
	} else if (root) {
		let original: Buffer;
		try {
			original = await readFile(baseline);
		} catch (error) {
			const hint = error instanceof Error && 'code' in error && error.code === 'ENOENT'
				? ' Use --updateBaselines to approve this screenshot.'
				: '';
			return {
				success: false,
				failureMessage: `Cannot read baseline for ${name} at ${baseline}: ${error}.${hint}`,
				data,
			};
		}
		const [oPng, newPng] = await Promise.all([
			parsePNG(original),
			parsePNG(buffer),
		]);
		const originalData = oPng.data;
		const newData = newPng.data;
		const len = originalData.length;

		if (len !== newData.length) {
			return {
				success: false,
				failureMessage: `Screenshot should match baseline: Different Size (${oPng.width}x${oPng.height} vs ${newPng.width}x${newPng.height})`,
				data,
			};
		}
		for (let i = 0; i < len; i++) {
			if (originalData.readUInt8(i) !== newData.readUInt8(i))
				return {
					success: false,
					failureMessage: `Screenshot should match baseline`,
					data,
				};
		}
	}

	return {
		success: true,
		failureMessage: 'Screenshot should match baseline',
		data,
	};
}

export default async function runPuppeteer(app: SpecRunner, figureDeadlines?: FigureDeadlines) {
	const concurrency = app.concurrency ?? 5;
	if (!Number.isSafeInteger(concurrency) || concurrency < 1)
		throw new Error('--concurrency must be a positive integer.');
	const entries = [app.entryFile, ...(app.additionalEntries ?? [])];
	if (new Set(entries.map(entry => resolve(entry))).size !== entries.length)
		throw new Error('Duplicate browser suite entry.');
	const instrumentation = getHostBenchmarkInstrumentation();
	const args = [
		'--no-sandbox',
		'--disable-setuid-sandbox',
		'--disable-gpu',
		'--font-render-hinting=none',
		'--disable-font-subpixel-positioning',
		'--animation-duration-scale=0',
		'--force-device-scale-factor=1', // avoid DPI scaling differences
		'--window-size=1280,1024', // set a fixed viewport size for ALL screenshots
		'--disable-infobars', // removes info bars on top
		'--hide-scrollbars', // makes scrollbars not appear in screenshots
		'--blink-settings=imagesEnabled=true', // ensure images always render
		'--enable-font-antialiasing',
		'--ignore-certificate-errors',
		'--disable-features=Translate,BackForwardCache,ColorPicker,SharedArrayBuffer,InterestCohort,NotificationIndicator,Prerender2',
		'--disable-background-timer-throttling',
		'--disable-backgrounding-occluded-windows',
		'--disable-renderer-backgrounding',
		'--mute-audio', // avoid potentially different audio stack warnings
		'--disable-extensions',
	];
	if (!app.ignoreCoverage && entries.length > concurrency)
		args.push('--js-flags=--no-compilation-cache');
	if (app.disableSecurity) args.push('--disable-web-security');

	const userDataDir = await mkdtemp(join(tmpdir(), 'cxl-spec-runner-'));
	let browserToClose: Browser | undefined;
	try {
		const browser = (browserToClose = await puppeteer.launch({
			headless: 'shell',
			signal: figureDeadlines?.signal,
			args,
			env: { ...process.env, HOME: userDataDir },
			pipe: true,
			timeout: 5000,
			userDataDir,
		}));
		if (app.verbose) app.log(`Puppeteer ${await browser.version()}`);

		const { suite, coverage } = await runPages(app, browser, entries, concurrency, figureDeadlines);
		const benchmark = await processBenchmarks(
			suite,
			() => getBenchmarkEnvironment(browser, args.join(' ')),
			app,
			coverage !== undefined,
			instrumentation,
		);
		const report = await generateReport(suite, coverage, {
			entryFile: app.entryFile,
			additionalEntries: app.additionalEntries,
			coverageRoot: app.vfsRoot ?? '.',
			expectedCoverageFiles: app.expectedCoverageFiles,
		});
		const documentDir = dirname(resolve(app.documentPath ?? 'test-report.html'));
		await writeSpecificationDocument(app.documentPath, suite, {
			imagePath: path => relative(documentDir, path).split(sep).map(encodeURIComponent).join('/'),
			baselinePath: app.baselinePath,
		});
		if (app.documentPath) app.onGeneratedFile?.(app.documentPath);
		report.benchmark = benchmark;
		return report;
	} finally {
		try {
			await browserToClose?.close();
		} finally {
			await rm(userDataDir, { recursive: true, force: true });
		}
	}
}

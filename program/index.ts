import { readFile, mkdir } from 'fs/promises';
import { join } from 'path';
import { spawn, type SpawnOptions } from 'child_process';
import { PassThrough } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import * as readline from 'node:readline';
import { inspect } from 'util';

inspect.defaultOptions.depth = null;

const codes = {
	reset: [0, 0],

	bold: [1, 22],
	dim: [2, 22],
	italic: [3, 23],
	underline: [4, 24],
	inverse: [7, 27],
	hidden: [8, 28],
	strikethrough: [9, 29],

	black: [30, 39],
	red: [31, 39],
	green: [32, 39],
	yellow: [33, 39],
	blue: [34, 39],
	magenta: [35, 39],
	cyan: [36, 39],
	white: [37, 39],
	gray: [90, 39],
	grey: [90, 39],

	brightRed: [91, 39],
	brightGreen: [92, 39],
	brightYellow: [93, 39],
	brightBlue: [94, 39],
	brightMagenta: [95, 39],
	brightCyan: [96, 39],
	brightWhite: [97, 39],

	bgBlack: [40, 49],
	bgRed: [41, 49],
	bgGreen: [42, 49],
	bgYellow: [43, 49],
	bgBlue: [44, 49],
	bgMagenta: [45, 49],
	bgCyan: [46, 49],
	bgWhite: [47, 49],
	bgGray: [100, 49],
	bgGrey: [100, 49],

	bgBrightRed: [101, 49],
	bgBrightGreen: [102, 49],
	bgBrightYellow: [103, 49],
	bgBrightBlue: [104, 49],
	bgBrightMagenta: [105, 49],
	bgBrightCyan: [106, 49],
	bgBrightWhite: [107, 49],

	// legacy styles for colors pre v1.0.0
	blackBG: [40, 49],
	redBG: [41, 49],
	greenBG: [42, 49],
	yellowBG: [43, 49],
	blueBG: [44, 49],
	magentaBG: [45, 49],
	cyanBG: [46, 49],
	whiteBG: [47, 49],
};

function color(code: number[]) {
	const open = `\u001b[${code[0]}m`;
	const close = `\u001b[${code[1]}m`;
	return (value: string) => open + value + close;
}

export const colors = {
	reset: color(codes.reset),
	bold: color(codes.bold),
	dim: color(codes.dim),
	italic: color(codes.italic),
	underline: color(codes.underline),
	inverse: color(codes.inverse),
	hidden: color(codes.hidden),
	strikethrough: color(codes.strikethrough),
	black: color(codes.black),
	red: color(codes.red),
	green: color(codes.green),
	yellow: color(codes.yellow),
	blue: color(codes.blue),
	magenta: color(codes.magenta),
	cyan: color(codes.cyan),
	white: color(codes.white),
	gray: color(codes.gray),
	grey: color(codes.grey),
	brightRed: color(codes.brightRed),
	brightGreen: color(codes.brightGreen),
	brightYellow: color(codes.brightYellow),
	brightBlue: color(codes.brightBlue),
	brightMagenta: color(codes.brightMagenta),
	brightCyan: color(codes.brightCyan),
	brightWhite: color(codes.brightWhite),
	bgBlack: color(codes.bgBlack),
	bgRed: color(codes.bgRed),
	bgGreen: color(codes.bgGreen),
	bgYellow: color(codes.bgYellow),
	bgBlue: color(codes.bgBlue),
	bgMagenta: color(codes.bgMagenta),
	bgCyan: color(codes.bgCyan),
	bgWhite: color(codes.bgWhite),
	bgGray: color(codes.bgGray),
	bgGrey: color(codes.bgGrey),
	bgBrightRed: color(codes.bgBrightRed),
	bgBrightGreen: color(codes.bgBrightGreen),
	bgBrightYellow: color(codes.bgBrightYellow),
	bgBrightBlue: color(codes.bgBrightBlue),
	bgBrightMagenta: color(codes.bgBrightMagenta),
	bgBrightCyan: color(codes.bgBrightCyan),
	bgBrightWhite: color(codes.bgBrightWhite),
	blackBG: color(codes.blackBG),
	redBG: color(codes.redBG),
	greenBG: color(codes.greenBG),
	yellowBG: color(codes.yellowBG),
	blueBG: color(codes.blueBG),
	magentaBG: color(codes.magentaBG),
	cyanBG: color(codes.cyanBG),
	whiteBG: color(codes.whiteBG),
};

export type ProgramParameters = Parameters<typeof parseParameters>[0];

type ParameterType<T extends Parameter> = T['type'] extends 'string'
	? string
	: T['type'] extends 'number'
		? number
		: boolean;

export type ParametersResult<T extends Record<string, Parameter>> = {
	[K in keyof T]?: T[K]['many'] extends true
		? ParameterType<T[K]>[]
		: ParameterType<T[K]>;
} & { $: string[] };

export interface Parameter {
	short?: string;
	type?: 'string' | 'boolean' | 'number';
	help: string;
	many?: boolean;
}

export interface HelpConfiguration {
	output?: (help: string) => void;
}

export interface ParseArgvHelpResult<T extends Record<string, Parameter>> {
	args: ParametersResult<T>;
	help: string;
	handled: boolean;
}

export interface ProgramConfiguration {
	name?: string;
	logColor?: keyof typeof colors;
}

export interface Package {
	name: string;
	version: string;
	repository?: string | { url: string; directory?: string };
}

export interface Logger {
	(...msg: unknown[]): void;
}

export interface Program {
	name: string;
	pkg: Package;
	log: Logger;
}

const StringValue = `"(?:[^"\\\\]|\\\\.)*"`;
const MultipleShort = `-(\\w\\w+)`;
const ArgValue = `\\s*=?\\s*(${StringValue}|[^-][^\\s]*)?`;
const SingleShortValue = `-(\\w)${ArgValue}`;
const Long = `--(\\w+)${ArgValue}`;

const ArgRegex = new RegExp(
	`\\s*(?:${MultipleShort}|${SingleShortValue}|${Long}|(${StringValue}|[^\\s]+))`,
	'g',
);

export type ParameterDefinition = {
	short?: string;
	type?: 'string' | 'boolean' | 'number';
	help?: string;
};

export const DefaultParameters = {
	help: {
		short: 'h',
		help: 'Show help.',
	},
	config: {
		help: 'Use JSON config file',
		short: 'c',
		type: 'string',
	},
} as const;

function unquote(value: string) {
	return value.startsWith('"') && value.endsWith('"')
		? value.slice(1, value.length - 1)
		: value;
}

function lookupParameter<T extends Record<string, Parameter>>(
	parameters: T,
	shortcut: string,
): [keyof T, Parameter] | undefined {
	for (const key in parameters) {
		if (parameters[key]?.short === shortcut) return [key, parameters[key]];
	}
}

function findParameter<T extends Record<string, Parameter>>(
	parameters: T,
	shortcut: string,
) {
	const match = lookupParameter(parameters, shortcut);
	if (match) return match;
	throw new Error(`Invalid parameter "${shortcut}"`);
}

function parseValue(param: Parameter, value: string | undefined): ParsedValue {
	if (param.type === 'number')
		return value === undefined ? 0 : parseInt(value);
	if (param.type === 'string')
		return value ?? '';

	return true;
}

type ParsedValue = string | number | boolean;
type ParsedParameters = Record<string, ParsedValue | ParsedValue[]> & {
	$: string[];
};

function setParam(
	result: ParsedParameters,
	[key, param]: [string, Parameter | undefined],
	value: string | undefined,
	source: 'raw' | 'argv' | 'group',
) {
	if (!param) throw new Error(`Parameter "${String(key)}" not supported`);

	if (source === 'raw' && value !== undefined && param.type !== 'number')
		value = unquote(value);
	const newValue = parseValue(param, value);
	const lastValue = result[key];

	if (lastValue !== undefined && !param.many)
		throw new Error(
			`Parameter ${String(key)} does not support multiple values`,
		);

	// handle rest parameter after boolean
	if (
		source !== 'group' &&
		value !== undefined &&
		(param.type === 'boolean' || param.type === undefined)
	)
		result.$.push(value);

	if (lastValue === undefined)
		result[key] = param.many ? [newValue] : newValue;
	else if (Array.isArray(lastValue)) lastValue.push(newValue);
	else if (param.many)
		result[key] = [lastValue, newValue];
	else throw new Error('Invalid parameter');
}

export function parseParameters<T extends Record<string, Parameter>>(
	parameters: T,
	input: string,
): ParametersResult<T>;
export function parseParameters(
	parameters: Record<string, Parameter>,
	input: string,
): ParsedParameters {
	const result: ParsedParameters = { $: [] };

	let m: RegExpExecArray | null;

	ArgRegex.lastIndex = 0;
	while ((m = ArgRegex.exec(input))) {
		const [, multipleShort, short, shortValue, long, longValue, restValue] =
			m;
		if (multipleShort)
			multipleShort
				.split('')
				.forEach(p =>
					setParam(result, findParameter(parameters, p), '', 'group'),
				);
		else if (short)
			setParam(result, findParameter(parameters, short), shortValue, 'raw');
		else if (long) setParam(result, [long, parameters[long]], longValue, 'raw');
		else if (restValue) result.$.push(unquote(restValue));
		else throw new Error('Invalid parameter');
	}

	return result;
}

function takesValue(param: Parameter) {
	return param.type === 'string' || param.type === 'number';
}

function inlineShortGroup(
	parameters: Record<string, Parameter>,
	token: string,
	equals: number,
) {
	const first = findParameter(parameters, token.charAt(1));
	const flags = [first];
	if (!takesValue(first[1])) {
		for (let i = 2; i < equals; i++) {
			const member = lookupParameter(parameters, token.charAt(i));
			const last = i === equals - 1;
			if (!member || takesValue(member[1]) !== last) break;
			if (last) return { flags, param: member };
			flags.push(member);
		}
	}
	return { flags: [], param: first };
}

function argvOptionValue(
	parameters: Record<string, Parameter>,
	param: Parameter,
	token: string,
	equals: number,
	next: string | undefined,
) {
	if (equals !== -1) return token.slice(equals + 1);
	if (!next?.startsWith('-')) return next;
	if (param.type !== 'number' || !/^-\d+$/.test(next)) return;
	for (const digit of next.slice(1)) {
		if (!lookupParameter(parameters, digit)) return next;
	}
}

export function parseArgvTokens<T extends Record<string, Parameter>>(
	parameters: T,
	argv: string[],
): ParametersResult<T>;
export function parseArgvTokens(
	parameters: Record<string, Parameter>,
	argv: string[],
): ParsedParameters {
	const result: ParsedParameters = { $: [] };

	for (let i = 0; i < argv.length; i++) {
		const token = argv[i];
		if (token === undefined) continue;

		if (token === '--') {
			for (const value of argv.slice(i + 1)) result.$.push(value);
			break;
		}

		if (token.startsWith('--')) {
			const equals = token.indexOf('=');
			const key =
				equals === -1 ? token.slice(2) : token.slice(2, equals);
			const param = parameters[key];
			if (!param) {
				result.$.push(token);
				continue;
			}

			const value = argvOptionValue(
				parameters,
				param,
				token,
				equals,
				argv[i + 1],
			);
			setParam(result, [key, param], value, 'argv');
			if (equals === -1 && value !== undefined) i++;
			continue;
		}

		if (token.startsWith('-') && token.length > 1) {
			const equals = token.indexOf('=');
			if (equals > 2) {
				const { flags, param } = inlineShortGroup(parameters, token, equals);
				for (const flag of flags) setParam(result, flag, '', 'group');
				setParam(result, param, token.slice(equals + 1), 'argv');
				continue;
			}

			const last = equals === -1 ? token.length - 1 : 1;
			let flagsOnly = true;
			for (let j = 1; j < last; j++) {
				const member = findParameter(parameters, token.charAt(j));
				setParam(result, member, '', 'group');
				if (takesValue(member[1])) flagsOnly = false;
			}

			const param = findParameter(parameters, token.charAt(last));
			if (last > 1 && (!flagsOnly || !takesValue(param[1]))) {
				setParam(result, param, '', 'group');
				continue;
			}

			const value = argvOptionValue(
				parameters,
				param[1],
				token,
				equals,
				argv[i + 1],
			);
			setParam(result, param, value, 'argv');
			if (equals === -1 && value !== undefined) i++;
			continue;
		}

		result.$.push(token);
	}

	return result;
}

export function parametersParser<T extends Record<string, Parameter>, R>(
	parameters: T,
	cb: (parsed: ParametersResult<T>) => R,
) {
	return (input: string) => cb(parseParameters(parameters, input));
}

type OperationFunction<T> = (() => Promise<T>) | Promise<T>;

interface OperationResult<T> {
	start: bigint;
	time: bigint;
	tasks: number;
	result: T;
}

function releaseInputErrorHandler(stdin: NodeJS.ReadStream, handler: (error: Error) => void) {
	if (!stdin.destroyed || !stdin.errored) stdin.off('error', handler);
}

const pipedInputs = new WeakMap<
	NodeJS.ReadStream,
	{ decoder: StringDecoder; rest: string; afterCR: boolean }
>();

function pipedByteEncoding(stdin: NodeJS.ReadStream) {
	const encoding = stdin.readableEncoding;
	return encoding === 'hex' || encoding === 'base64' || encoding === 'base64url'
		? encoding
		: undefined;
}

interface InputQueue {
	pipeEncoding?: BufferEncoding;
	readingPipe?: boolean;
	tail?: Promise<string>;
	failure?: Error;
	onError: (error: Error) => void;
}

const pendingInputs = new WeakMap<NodeJS.ReadStream, InputQueue>();

async function queueInput(stdin: NodeJS.ReadStream, prompt: string, mask?: boolean) {
	const queue: InputQueue = pendingInputs.get(stdin) ?? {
		onError: error => {
			if (queue.failure) return;
			queue.failure = error;
			const state = pipedInputs.get(stdin);
			if (state) {
				stdin.pause();
				const encoding = pipedByteEncoding(stdin);
				if (encoding) {
					state.rest += state.decoder.write(takeEncodedInput(stdin, encoding));
				} else if (stdin.readableLength) {
					const buffered: Buffer | string | null = stdin.read(stdin.readableLength);
					if (buffered && !queue.readingPipe)
						state.rest += typeof buffered === 'string' ? buffered : state.decoder.write(buffered);
				}
				const end = Math.max(state.rest.lastIndexOf('\n'), state.rest.lastIndexOf('\r'));
				state.rest = state.rest.slice(0, end + 1);
				if (state.rest.endsWith('\r')) state.rest += '\n';
				if (!state.rest) state.afterCR = false;
				state.decoder = new StringDecoder();
				const restore = queue.pipeEncoding ?? stdin.readableEncoding;
				if (restore) stdin.setEncoding(restore);
			}
		},
	};
	const checkFailure = () => {
		if (queue.failure) throw queue.failure;
	};
	const read = async () => {
		if (!stdin.isTTY) return readPipedLine(stdin, queue);
		checkFailure();
		process.stdout.write(prompt);
		checkFailure();
		return readTTYLine(stdin, checkFailure, mask);
	};
	const previous = queue.tail;
	const { promise: current, resolve } = Promise.withResolvers<string>();
	queue.tail = current;
	if (!previous) {
		pendingInputs.set(stdin, queue);
		stdin.on('error', queue.onError);
	}
	resolve(previous ? previous.then(read) : read());
	let failed = true;
	try {
		const answer = await current;
		failed = false;
		return answer;
	} finally {
		if ((failed || queue.tail === current) && pendingInputs.get(stdin) === queue) {
			pendingInputs.delete(stdin);
			if (failed && stdin.isTTY) stdin.pause();
			stdin.off('error', queue.onError);
		}
	}
}

async function readPipedLine(stdin: NodeJS.ReadStream, queue: InputQueue) {
	const state = pipedInputs.get(stdin) ?? {
		decoder: new StringDecoder(),
		rest: '',
		afterCR: false,
	};
	pipedInputs.set(stdin, state);
	const { promise, resolve, reject } = Promise.withResolvers<string>();
	let line = '';
	let answered = false;

	function onError(error: Error) {
		if (answered) return;
		pipedInputs.delete(stdin);
		reject(error);
	}

	function onClose() {
		if (!answered) onError(new Error('Input closed'));
	}

	function onEnd() {
		if (answered) return;
		pipedInputs.delete(stdin);
		const answer = line + state.decoder.end();
		if (answer) resolve(answer);
		else reject(new Error('End of input'));
	}

	const encoding = pipedByteEncoding(stdin);

	function onData(chunk: Buffer | string) {
		if (encoding && typeof chunk === 'string') chunk = Buffer.from(chunk, 'latin1');
		return consume(typeof chunk === 'string' ? chunk : state.decoder.write(chunk));
	}

	function consume(text: string) {
		if (answered) {
			state.rest += text;
			return true;
		}
		if (!text) return false;
		if (state.afterCR && text.startsWith('\n')) text = text.slice(1);
		state.afterCR = false;
		const end = text.search(/[\r\n]/);
		if (end < 0) {
			line += text;
			return false;
		}
		state.afterCR = text[end] === '\r';
		state.rest = text.slice(end + 1);
		answered = true;
		resolve(line + text.slice(0, end));
		return true;
	}

	const rest = state.rest;
	state.rest = '';
	if (consume(rest)) return promise;
	try {
		if (queue.failure) onError(queue.failure);
		else if (stdin.errored) onError(stdin.errored);
		else if (stdin.readableEnded) onEnd();
		else if (stdin.closed) onClose();
		else {
			stdin.once('error', onError);
			stdin.once('end', onEnd);
			stdin.once('close', onClose);
			if (encoding) {
				const buffered = takeEncodedInput(stdin, encoding);
				queue.pipeEncoding = encoding;
				stdin.setEncoding('latin1');
				if (onData(buffered)) return promise;
			}
			queue.readingPipe = true;
			stdin.on('data', onData);
			stdin.resume();
		}
		return await promise;
	} finally {
		stdin.pause();
		stdin.off('data', onData);
		queue.readingPipe = false;
		queue.pipeEncoding = undefined;
		if (encoding && stdin.readableEncoding !== encoding) stdin.setEncoding(encoding);
		stdin.off('end', onEnd);
		stdin.off('close', onClose);
		releaseInputErrorHandler(stdin, onError);
	}
}

export async function input({
	prompt,
	mask,
}: {
	prompt: string;
	mask?: boolean;
}) {
	const stdin = process.stdin;
	if (!stdin.isTTY) {
		process.stdout.write(prompt);
		if (mask) throw new Error('Masked input requires a TTY');
	}
	return queueInput(stdin, prompt, mask);
}

const ignoredMaskedSequences = [
	'\u001b[A', '\u001b[B', '\u001b[C', '\u001b[D',
	'\u001bOA', '\u001bOB', '\u001bOC', '\u001bOD',
	'\u001b[H', '\u001b[F', '\u001bOH', '\u001bOF', '\u001b[3~',
	'\u001b[200~', '\u001b[201~',
];

function takeEncodedInput(
	stdin: NodeJS.ReadStream & {
		_readableState?: {
			decoder: { lastNeed: number; lastTotal: number; lastChar: Buffer };
		};
	},
	encoding: BufferEncoding,
) {
	stdin.pause();
	const text: string = stdin.read() ?? '';
	const bytes = Buffer.from(text, encoding);
	const decoder = stdin._readableState?.decoder;
	if (!decoder) return bytes;
	const { lastNeed, lastTotal, lastChar } = decoder;
	return lastNeed
		? Buffer.concat([bytes, lastChar.subarray(0, lastTotal - lastNeed)])
		: bytes;
}

function ttyEncoding(stdin: NodeJS.ReadStream) {
	const encoding = stdin.readableEncoding;
	const switchEncoding = encoding && !['utf8', 'hex', 'latin1'].includes(encoding);
	const byteEncoding = switchEncoding ? 'latin1' : encoding;
	return {
		byteEncoding,
		prepare() {
			if (!switchEncoding) return;
			const buffered = takeEncodedInput(stdin, encoding);
			stdin.setEncoding('latin1');
			return buffered;
		},
		restore() {
			if (switchEncoding && stdin.readableEncoding !== encoding)
				stdin.setEncoding(encoding);
		},
	};
}

function erasePreviousWord(value: string[]) {
	while (/\s/.test(value.at(-1) ?? '')) value.pop();
	while (/\S/.test(value.at(-1) ?? '')) value.pop();
}

async function readTTYLine(
	stdin: NodeJS.ReadStream,
	checkFailure: () => void,
	mask?: boolean,
) {
	const { byteEncoding, prepare, restore } = ttyEncoding(stdin);
	if (!mask) {
		if (stdin.errored) throw stdin.errored;
		if (stdin.closed || stdin.readableEnded) throw new Error('End of input');

		const wasRaw = stdin.isRaw;
		class PromptStream extends PassThrough {
			setRawMode(enabled: boolean) {
				if (!wasRaw) stdin.setRawMode(enabled);
			}
		}
		const stream = new PromptStream({ defaultEncoding: byteEncoding ?? 'utf8' });
		const rl = readline.createInterface({
			terminal: Boolean(process.stdout.isTTY),
			prompt: '',
			input: stream,
			output: process.stdout,
		});
		const { promise, resolve, reject } = Promise.withResolvers<string>();
		const onClose = () => reject(new Error('End of input'));
		const onLine = (line: string) => {
			resolve(line);
			rl.close();
		};
		try {
			checkFailure();
			rl.once('line', onLine);
			rl.once('close', onClose);
			rl.once('error', reject);
			stdin.once('error', reject);
			stdin.once('close', onClose);
			const buffered = prepare();
			if (buffered?.length) stream.write(buffered);
			stdin.pipe(stream);
			return await promise;
		} finally {
			rl.off('line', onLine);
			rl.off('close', onClose);
			rl.off('error', reject);
			stdin.unpipe(stream);
			stdin.pause();
			releaseInputErrorHandler(stdin, reject);
			stdin.off('close', onClose);
			rl.close();
			stream.destroy();
			restore();
		}
	}

	const wasRaw = stdin.isRaw;
	const { promise, resolve, reject } = Promise.withResolvers<string>();
	const value: string[] = [];
	const onEnd = () => reject(new Error('End of input'));
	const decoder = new StringDecoder('utf8');
	let prefix = '';
	const onData = (chunk: string | Buffer) => {
		if (typeof chunk === 'string' && byteEncoding && byteEncoding !== 'utf8')
			chunk = Buffer.from(chunk, byteEncoding);
		for (const ch of typeof chunk === 'string' ? chunk : decoder.write(chunk)) {
			if (prefix) {
				const candidate = prefix + ch;
				if (ignoredMaskedSequences.includes(candidate)) {
					prefix = '';
					continue;
				}
				if (ignoredMaskedSequences.some(sequence => sequence.startsWith(candidate))) {
					prefix = candidate;
					continue;
				}
				value.push(...prefix);
				prefix = '';
			}
			if (ch === '\u001b') {
				prefix = ch;
				continue;
			}
			if (ch === '\r' || ch === '\n') {
				stdin.off('data', onData);
				resolve(value.join(''));
				return;
			}
			if (ch === '\u0004') {
				if (value.length) continue;
				stdin.off('data', onData);
				return onEnd();
			}
			if (ch === '\u0003') process.exit(130);
			else if (ch === '\u0015') value.length = 0;
			else if (ch === '\u0017') erasePreviousWord(value);
			else if (ch === '\b' || ch === '\u007f') value.pop();
			else value.push(ch);
		}
	};

	try {
		if (stdin.errored) throw stdin.errored;
		if (stdin.readableEnded || stdin.closed) onEnd();
		else {
			stdin.setRawMode(true);
			checkFailure();
			stdin.once('end', onEnd);
			stdin.once('close', onEnd);
			stdin.once('error', reject);
			const buffered = prepare();
			stdin.on('data', onData);
			if (buffered) onData(buffered);
			stdin.resume();
		}
		const answer = await promise;
		process.stdout.write('\n');
		return answer;
	} finally {
		stdin.off('data', onData);
		stdin.off('end', onEnd);
		stdin.off('close', onEnd);
		releaseInputErrorHandler(stdin, reject);
		stdin.pause();
		restore();
		if (stdin.isRaw !== wasRaw) stdin.setRawMode(wasRaw);
	}
}

function hrtime(): bigint {
	return process.hrtime.bigint();
}

export async function operation<T>(
	fn: OperationFunction<T>,
): Promise<OperationResult<T>> {
	const start = hrtime();
	const item = await (typeof fn === 'function' ? fn() : fn);
	const end = hrtime();
	const result = {
		start,
		tasks: 1,
		time: end - start,
		result: item,
	};
	return result;
}

export function parseArgv<T extends Record<string, Parameter>>(
	parameters: T,
	argv = process.argv.slice(2),
) {
	return parseArgvTokens(parameters, argv);
}

function parameterUsage(name: string, parameter: Parameter) {
	const type =
		parameter.type === 'string' || parameter.type === 'number'
			? ` <${parameter.type}>`
			: '';
	const long = `--${name}${type}`;
	return parameter.short ? `-${parameter.short}, ${long}` : long;
}

export function formatHelp<T extends Record<string, Parameter>>(parameters: T) {
	const options = Object.keys(parameters).map(name => {
		const parameter = parameters[name];
		if (!parameter) throw new Error(`Invalid parameter "${name}"`);
		return [parameterUsage(name, parameter), parameter.help] as const;
	});
	const width = Math.max(...options.map(([usage]) => usage.length), 0);
	const body = options.map(
		([usage, help]) => `  ${usage.padEnd(width)}  ${help}`,
	);

	return body.join('\n');
}

export function parseArgvHelp<T extends Record<string, Parameter>>(
	parameters: T,
	argv = process.argv.slice(2),
	config: HelpConfiguration = {},
): ParseArgvHelpResult<T> {
	const args = parseArgvTokens(parameters, argv);
	const help = formatHelp(parameters);
	const helpValue = args.help;
	const handled = typeof helpValue === 'boolean' && helpValue;
	if (handled) (config.output || console.log)(help);
	return { args, help, handled };
}

/**
 * Creates a directory recursively
 */
export async function mkdirp(dir: string) {
	await mkdir(dir, { recursive: true });
}

/**
 * Read and parse a JSON file, ignores errors.
 * @param fileName Path of file to parse
 */
export function parseJson<T>(source: string): T {
	const value: T = JSON.parse(source);
	return value;
}

export async function readJson<T>(
	fileName: string,
	defaultValue?: T,
): Promise<T> {
	try {
		const source = await readFile(fileName, 'utf8');
		return parseJson<T>(source.startsWith('\uFEFF') ? source.slice(1) : source);
	} catch (e) {
		if (defaultValue !== undefined) return defaultValue;
		throw e;
	}
}

export function getErrorCode(error: Error): string | undefined {
	const code: unknown = Object.getOwnPropertyDescriptor(error, 'code')?.value;
	return typeof code === 'string' ? code : undefined;
}

export function log(prefix: string | (() => string), ...msg: unknown[]) {
	console.log(typeof prefix === 'string' ? prefix : prefix(), ...msg);
}

export function sh(cmd: string, options: SpawnOptions = {}) {
	return new Promise<string>((resolve, reject) => {
		const proc = spawn(cmd, [], {
			shell: true,
			stdio: ['inherit', 'pipe', 'pipe'],
			...options,
		});
		let output = '';
		const append = (text: string) => {
			output += text;
		};
		proc.stdout?.setEncoding('utf8').on('data', append);
		proc.stderr?.setEncoding('utf8').on('data', append);
		proc.on('error', reject);
		proc.on('close', (code, signal) => {
			if (code === 0) return resolve(output);
			const message =
				output ||
				(signal
					? `Command terminated by signal ${signal}`
					: `Command failed with exit code ${code}`);
			reject(new Error(message));
		});
	});
}

export function program(
	name: string | ProgramConfiguration,
	startFn: (p: Program) => void | Promise<void>,
) {
	const config = typeof name === 'string' ? { name } : name;

	return async () => {
		const basePath = import.meta.dirname;
		const pkg = await readJson<Package>(join(basePath, 'package.json'), {
			name: config.name || '',
			version: '',
		});
		const name = config.name || pkg.name;
		const color = config.logColor || 'green';
		const logPrefix = colors[color](name);

		try {
			return await startFn({
				pkg,
				name,
				log: log.bind(log, () => logPrefix),
			});
		} catch (e) {
			console.error(e);
			process.exitCode = 1;
		}
	};
}

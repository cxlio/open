export interface Options {
	/**
	 * Perform a basename-only match.
	 */
	matchBase?: boolean;

	/**
	 * Enable gitignore-like pattern semantics:
	 * - Leading `/` anchors to path root
	 * - Trailing `/` matches directories (prefix match)
	 * - Patterns without `/` match basenames (like matchBase)
	 * - `#` starts a comment (unless escaped)
	 * - Trailing spaces are trimmed (unless escaped)
	 */
	gitignore?: boolean;
}

function prepareGlob(glob: string, gitignore: boolean | undefined, index: number) {
	if (gitignore && index === 0 && glob.startsWith('\uFEFF')) glob = glob.slice(1);
	if (gitignore && glob.endsWith('\r')) glob = glob.slice(0, -1);
	let bangs = 0;
	if (!glob.startsWith('!(')) {
		while (glob[bangs] === '!') bangs++;
	}
	const negate = bangs % 2 === 1;
	glob = glob.slice(bangs);
	if (!gitignore)
		return { glob, negate, matchesNothing: negate && !glob };
	if (!bangs && glob[0] === '#')
		return { glob, negate, matchesNothing: true };
	while (glob.length > 0 && glob.endsWith(' ') && !glob.endsWith('\\ '))
		glob = glob.slice(0, -1);
	if (/^\/*$/.test(glob))
		return { glob, negate, matchesNothing: true };
	glob = glob.replace(/\\ $/, ' ');

	return { glob, negate, matchesNothing: false };
}

function digitRange(low: number, high: number) {
	return low === high ? String(low) : `[${low}-${high}]`;
}

function boundedDigits(bound: string, lower: boolean) {
	let length = bound.length;
	while (length && bound[length - 1] === (lower ? '0' : '9')) length--;
	let result = length < bound.length ? `[0-9]{${bound.length - length}}` : '';
	for (let i = length - 1; i >= 0; i--) {
		const digit = Number(bound[i]);
		const remaining = bound.length - i - 1;
		const low = lower ? digit + 1 : 0;
		const high = lower ? 9 : digit - 1;
		if (!remaining) result = digitRange(lower ? digit : 0, lower ? 9 : digit);
		else if (low > high) result = digit + result;
		else result = `(?:${digit}${result}|${digitRange(low, high)}[0-9]{${remaining}})`;
	}
	return result;
}

function fixedWidthRange(start: string, end: string) {
	if (start === end) return start;

	let i = 0;
	while (start[i] === end[i]) i++;
	const prefix = start.slice(0, i);
	const low = Number(start[i]);
	const high = Number(end[i]);
	const remaining = start.length - i - 1;
	if (!remaining) return prefix + digitRange(low, high);

	const parts = [
		low + boundedDigits(start.slice(i + 1), true),
		high + boundedDigits(end.slice(i + 1), false),
	];
	if (high > low + 1)
		parts.push(`${digitRange(low + 1, high - 1)}[0-9]{${remaining}}`);
	return `${prefix}(?:${parts.join('|')})`;
}

/*
 * The `globToRegexString` function converts a single glob pattern into its equivalent
 * regular expression string. It supports advanced glob features like groups, ranges,
 * and special characters, while ensuring path-specific behaviors.
 *
 * It processes each character of the glob pattern to build the regex incrementally,
 * handling edge cases such as unclosed groups, escaped characters, and match modifiers.
 * This low-level utility is used internally by the `globToRegex` function for pattern matching.
 */
function globToRegexString(
	{ glob, negate, matchesNothing }: ReturnType<typeof prepareGlob>,
	options: Options,
	ordered = false,
): string {
	if (matchesNothing) return '(?!)';
	if (!glob) return '[\\s\\S]*';

	const branches = options.gitignore && simpleAlternatives(glob);
	const fullPath = ordered || negate;
	const positive = branches
		? compileAlternatives(branches, options, fullPath, glob.startsWith('{'))
		: compilePositive(glob, options, fullPath, false);
	return negate && !ordered ? `^(?:(?!${positive})[\\s\\S]*)$` : positive;
}

function compileArray(patterns: readonly string[], options: Options) {
	const rules = patterns.map((p, i) => prepareGlob(p, options.gitignore, i));
	const ordered = options.gitignore && rules.some(rule => rule.negate);
	const sources = rules.map(rule => {
		const pattern = globToRegexString(rule, options, ordered);
		if (options.gitignore) createRegex(pattern, patterns);
		return pattern;
	});
	if (!ordered) return `(?:${sources.join('|')})`;

	let source = '(?!)';
	const exceptions: string[] = [];
	function applyExceptions() {
		if (!exceptions.length) return;
		source = `(?!${exceptions.join('|')})(?:${source})`;
		exceptions.length = 0;
	}

	for (const [i, pattern] of sources.entries()) {
		if (rules[i]?.negate) exceptions.push(pattern);
		else {
			applyExceptions();
			source = `${pattern}|${source}`;
		}
	}
	applyExceptions();
	return `^(?:${source})`;
}

function simpleAlternatives(glob: string) {
	if (glob.includes('|') && !/[\\"[({]/.test(glob)) return glob.split('|');
	if (glob.startsWith('{') && glob.endsWith('}') && glob.includes(',')) {
		const list = glob.slice(1, -1);
		if (!/[\\"[({}]/.test(list)) return list.split(',');
	}
}

function compileAlternatives(
	branches: string[],
	options: Options,
	fullPath: boolean,
	braceList: boolean,
) {
	const parts = branches.map(branch =>
		/^\/*$/.test(branch) ? '(?!)' : compilePositive(branch, options, fullPath, braceList),
	);
	return `(?:${parts.join('|')})`;
}

function isLiteralName(glob: string, hasRange: boolean) {
	if (hasRange) return false;
	if (glob.startsWith('**/')) glob = glob.slice(3);
	return /^(?:[^/\\*?[(|{"]|\\[^/]|"(?:[^/\\"]|\\[^/])+")*$/.test(glob);
}

const namedClasses = [
	['[:alnum:]', 'a-zA-Z0-9'],
	['[:alpha:]', 'a-zA-Z'],
	['[:blank:]', ' \t'],
	['[:cntrl:]', '\x00-\x1f\x7f'],
	['[:digit:]', '0-9'],
	['[:graph:]', '\x21-\x7e'],
	['[:lower:]', 'a-z'],
	['[:print:]', '\x20-\x7e'],
	['[:punct:]', '\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e'],
	['[:space:]', '\t-\r '],
	['[:upper:]', 'A-Z'],
	['[:xdigit:]', '0-9a-fA-F'],
] as const;

function compilePositive(
	pattern: string,
	options: Options,
	fullPath: boolean,
	braceList: boolean,
): string {
	const { matchBase, gitignore } = options;
	const anchoredToRoot = gitignore && pattern.startsWith('/');
	const dirOnly = gitignore && pattern.endsWith('/');
	const offset = anchoredToRoot ? 1 : 0;
	const glob = pattern.slice(offset, dirOnly ? -1 : pattern.length);
	let branches: string[] | undefined;
	let braceBranches: string[] | undefined;
	let braceStart = 1;
	let patternStart = 0;
	const len = glob.length;
	let reStr = '';
	let inGroup = 0;
	let hasRange = false;
	let inParens = 0;
	let hasTopLevelAlternation = false;
	let lastSeparator = -1;
	let inQuotes = false;
	let isStartOfPath = true;
	const parensMod: (string | number)[] = [];

	function bracketMembers(start: number, end: number) {
		const members = glob.slice(start, end);
		if (!gitignore) return members;
		return members.replace(/\\[\\a-zA-Z0-9]/g, pair =>
			pair[1] === '\\' ? pair : pair.slice(1),
		);
	}

	function scanBracket(start: number) {
		const negated = gitignore && (glob[start] === '!' || glob[start] === '^');
		if (negated) start++;
		let slash = -1;
		let members = '';
		let from = start;
		let end = start;
		for (; end < len; end++) {
			if (gitignore && glob.startsWith('[:', end)) {
				const named = namedClasses.find(([token]) => glob.startsWith(token, end));
				if (named) {
					const [token, range] = named;
					members += bracketMembers(from, end) + range;
					end += token.length - 1;
					from = end + 1;
					continue;
				}
			}
			if (gitignore && glob[end] === '\\' && /[\\[]/.test(glob[end + 1] ?? ''))
				end++;
			if (glob[end] === ']' && end !== start && glob[end - 1] !== '\\') break;
			if (glob[end] === '/') slash = end;
		}
		members += bracketMembers(from, end + 1);
		return { start, end, negated, slash, members };
	}

	function matchBrackets(index: number) {
		const { start, end, negated, slash, members } = scanBracket(index);
		const excludesSlash = negated || glob[start] === '^';
		if (slash !== -1 && !excludesSlash) lastSeparator = slash;
		if (end === len && negated && glob[start] === ']')
			return [end, '(?!)'] as const;

		const literal = glob[start] === ']' ? '\\' : '';
		const result = `[${negated ? '^' : ''}${literal}${members}`;
		const repeated = glob[end + 1] === '+';
		if (repeated && slash === -1)
			return [end + 1, `${reStr}(?:(?!/)${result})+`] as const;

		const prefix = slash === -1 ? '(?!/)' : '';
		return [
			repeated ? end + 1 : end,
			`${reStr}${prefix}${result}${repeated ? '+' : ''}`,
		] as const;
	}

	function matchParens(start: number) {
		const mod = glob[start - 1];
		if (mod === '*' && isStartOfPath) parensMod.push('^*');
		else if (mod === '*' || mod === '+' || mod === '?') parensMod.push(mod);
		else if (mod !== '!') parensMod.push('');
		if (!inParens) {
			let foundClosing = false;
			let quoted = false;
			let a = start;
			while (++a < len) {
				if (glob[a] === '\\') a++;
				else if (glob[a] === '"') quoted = !quoted;
				else if (!quoted && glob[a] === '[') a = scanBracket(a + 1).end;
				else if (!quoted && glob[a] === ')') {
					foundClosing = true;
					inParens++;
					break;
				}
			}
			if (!foundClosing) {
				reStr += '\\(';
				isStartOfPath = false;
			} else reStr += '(';
		} else {
			inParens++;
			reStr += '(';
		}
	}

	function isEndOfPath(start: number) {
		for (let a = start + 1; a < len; a++) {
			if (glob[a] === '/') return true;
			if (glob[a] && glob[a] !== ')' && glob[a] !== '}') return false;
		}
		return true;
	}

	let i = 0;
	let branchStart = 0;
	type Boundary = 'root' | 'segment' | 'embedded';
	const groupBoundaries: {
		boundary: Boundary;
		guardStart: number;
		pending: number;
		directories: boolean;
		separatorStart: number;
	}[] = [];
	type Replacement = { start: number; end: number; replacement: string };
	const emptyGuards: Replacement[] = [];
	const directorySeparators: Replacement[] = [];
	let directoryEnd = -2;
	const pendingTerminals: (Replacement & { segmentEnd?: boolean })[] = [];
	let modifierIndex = -2;
	let groupEnd = -2;

	function currentBoundary(start = i): Boundary {
		if (glob[start - 1] === '/') return 'segment';
		if (start !== branchStart) return 'embedded';
		return groupBoundaries.at(-1)?.boundary ?? 'root';
	}

	function openGroup() {
		groupBoundaries.push({
			boundary: currentBoundary(modifierIndex === i - 1 ? i - 1 : i),
			pending: pendingTerminals.length,
			guardStart: emptyGuards.length,
			directories: true,
			separatorStart: directorySeparators.length,
		});
		const mod = glob[i] === '(' && parensMod.at(-1);
		if (mod === '?' || mod === '*' || mod === '^*') {
			const start = reStr.length - 1;
			emptyGuards.push({ start, end: start, replacement: '(?:' });
		}
		branchStart = i + 1;
	}

	function recordDirectoryEnd() {
		if (glob[i - 1] !== '/') return directoryEnd === i - 1;
		const end = reStr.length;
		const optional = gitignore && glob[i] === '|';
		if (reStr.endsWith('/')) {
			let escapes = 0;
			while (reStr[end - 2 - escapes] === '\\') escapes++;
			directorySeparators.push({
				start: end - 1 - (escapes % 2),
				end: optional ? end + 1 : end,
				replacement: '/',
			});
		} else if (optional)
			directorySeparators.push({ start: end, end: end + 1, replacement: '' });
		return true;
	}

	function recordEmptyBranch() {
		if (branchStart !== i || !groupBoundaries.length) return;
		const start = reStr.length;
		emptyGuards.push({
			start,
			end: start,
			replacement: segmentGuard,
		});
	}

	function nextBranch() {
		recordEmptyBranch();
		const group = groupBoundaries.at(-1);
		if (group && !recordDirectoryEnd()) group.directories = false;
		branchStart = i + 1;
	}

	function endsGlobstarSegment(after: string | undefined) {
		return after === '/' || !after || endsAlternative(after);
	}

	function precedesFilenameStar(mod: string | number) {
		return (
			typeof mod !== 'number' &&
			glob[i + 1] === '*' &&
			!['*', '(', '/'].includes(glob[i + 2] ?? '')
		);
	}

	function closeGroup(next: string | undefined, mod: string | number = '') {
		const required = mod === '' || mod === '+';
		groupEnd = i;
		recordEmptyBranch();
		const group = groupBoundaries.pop();
		if (!group) return;
		const continued = !!next && !endsAlternative(next);
		if (continued) {
			if (next === '/' && pendingTerminals.length > group.pending) {
				const boundaries = pendingTerminals.slice(group.pending).filter(r => r.segmentEnd);
				reStr = applyReplacements(boundaries);
			}
			pendingTerminals.length = group.pending;
		}
		if (required && group.directories && recordDirectoryEnd()) {
			directoryEnd = i;
			const after = glob[i + 3];
			if (glob.startsWith('**', i + 1) && endsGlobstarSegment(after)) {
				const separators = directorySeparators.slice(group.separatorStart);
				for (const separator of separators)
					if (separator.replacement && after !== '/') separator.replacement = '(?:/|$)';
				reStr = applyReplacements(separators);
			}
		}
		if (continued || directoryEnd !== i)
			directorySeparators.length = group.separatorStart;

		finishGroup(mod, group.guardStart, continued);
	}

	function finishGroup(mod: string | number, guardStart: number, continued: boolean) {
		reStr += ')';
		if (typeof mod === 'number') {
			emptyGuards.length = guardStart;
			return;
		}
		const repeat = mod === '^*' ? (isEndOfPath(i) ? '+' : '*') : mod;
		reStr += repeat;
		const beforeStar = precedesFilenameStar(mod);
		if (beforeStar || (!continued && groupBoundaries.length)) {
			if (repeat === '?' || repeat === '*') {
				const end = reStr.length;
				emptyGuards.push({
					start: end - 1,
					end,
					replacement: (repeat === '*' ? '+' : '') + '|' + segmentGuard + ')',
				});
			}
			if (!beforeStar) return;
			if (emptyGuards.length > guardStart)
				reStr = applyReplacements(emptyGuards.slice(guardStart));
		}
		emptyGuards.length = guardStart;
	}

	function parsePunctuation(c: string, la: string | undefined) {
		const modifier = la === '(' && '@+?*!'.includes(c);
		if (inQuotes && (modifier || '()|?+{},'.includes(c))) {
			reStr += c === '@' || c === '!' ? c : '\\' + c;
			isStartOfPath = false;
			return true;
		}
		if (modifier) modifierIndex = i;
		switch (c) {
			case '.':
				if ((inGroup || braceList) && !inQuotes && la === '.') {
					hasRange = true;
					const prev = glob[i - 1];
					reStr =
						reStr.slice(0, reStr.length - 1) +
						`[${prev}-${glob[i + 2]}]`;
					i += 2;
				} else if (la !== '.') {
					if (la === '/' && (glob[i - 1] === '/' || !glob[i - 1])) {
						reStr += '(?:\\./)?';
						i++;
					} else reStr += '(?!(?<=^|/)[.][.])\\.';
				} else reStr += '\\.';
				isStartOfPath = false;
				return true;
			case '\\':
				reStr += gitignore && la && /[a-zA-Z0-9]/.test(la) ? la : `\\${la}`;
				i++;
				isStartOfPath = false;
				return true;
			case '!':
				if (la === '(') {
					reStr += '(?:(?!';
					parensMod.push(i + 2);
				} else {
					reStr += '\\!';
					isStartOfPath = false;
				}
				return true;
			case '"':
				inQuotes = !inQuotes;
				reStr += '"?';
				isStartOfPath = false;
				return true;
			case '^':
				reStr += '\\^';
				isStartOfPath = false;
				return true;
			default:
				return false;
		}
	}

	const segmentGuard = '(?!(?<=^|/)[.])';
	const segmentChar = segmentGuard + '[^/]';

	function parseModifier(c: string, la: string | undefined) {
		switch (c) {
			case '+':
				if (la !== '(') {
					reStr +=
						inParens || (glob[i - 1] === ')' && glob[i - 2] !== '\\')
							? '+'
							: '\\+';
					isStartOfPath = false;
				}
				return true;
			case '@':
				if (la !== '(') {
					reStr += '@';
					isStartOfPath = false;
				}
				return true;
			case '$':
			case '=':
				reStr += '\\' + c;
				isStartOfPath = false;
				return true;
			case '?':
				if (la !== '(') {
					if (!glob[i - 1] || glob[i - 1] === '/') reStr += '[^/.]';
					else if (
						glob[i - 1] === '*' ||
						groupEnd === i - 1 ||
						startsAlternative()
					)
						reStr += segmentChar;
					else reStr += '[^/]';
					isStartOfPath = false;
				}
				return true;
			default:
				return false;
		}
	}

	function parseDecimalRange(dots: number) {
		if (dots === i + 2 && glob[dots + 3] === '}') return;
		const range = /^\{(\d+)\.\.(\d+)\}/.exec(glob.slice(i));
		if (!range) return;
		const [whole, start, end] = range;
		if (!start || !end) return;
		const min = start.length;
		const max = end.length;
		if (min === max) {
			if (start > end) return;
			reStr += fixedWidthRange(start, end);
		} else {
			if (min > max || /^0\d/.test(start) || end.startsWith('0')) return;
			reStr += boundedDigits(start, true) + '|';
			if (max > min + 1) reStr += `[1-9][0-9]{${min},${max - 2}}|`;
			reStr += fixedWidthRange('1'.padEnd(max, '0'), end);
		}
		i += whole.length - 2;
	}

	function braceDelimiter() {
		let quoted = false;
		let a = i;
		while (++a < len) {
			const c = glob[a];
			if (c === '\\') a++;
			else if (c === '"') quoted = !quoted;
			else if (!quoted) {
				if (c === '}') break;
				if (c === '[') a = scanBracket(a + 1).end;
				else if (c === ',' || (c === '.' && glob[a + 1] === '.')) return a;
			}
		}
		return -1;
	}

	function startBraceList() {
		if (gitignore && i === 0 && pattern === glob && glob.endsWith('}'))
			braceBranches = [];
	}

	function parseGroup(c: string, la: string | undefined) {
		switch (c) {
			case '(':
				matchParens(i);
				if (inParens) openGroup();
				return true;
			case ')':
				if (inParens) {
					const mod = parensMod.pop() ?? '';
					inParens--;
					closeGroup(la, mod);
					if (typeof mod === 'number') {
						const replacement = '(?:/|$)';
						if (!la || la === '/') reStr += replacement;
						else if (endsAlternative(la)) {
							const start = reStr.length;
							pendingTerminals.push({ start, end: start, replacement, segmentEnd: true });
						}
						const wildcard =
							lastSeparator >= mod ? '[\\s\\S]*' : '[^/]*';
						reStr += `)${wildcard})`;
					}
				} else {
					reStr += '\\)';
					isStartOfPath = false;
				}
				return true;
			case '[':
				if (inQuotes) {
					reStr += '\\[';
					isStartOfPath = false;
				} else [i, reStr] = matchBrackets(i + 1);
				return true;
			case ']':
				reStr += '\\]';
				isStartOfPath = false;
				return true;
			case '{': {
				const delimiter = braceDelimiter();
				if (delimiter !== -1) {
					startBraceList();
					inGroup++;
					openGroup();
					reStr += '(?:';
					if (glob[delimiter] === '.') parseDecimalRange(delimiter);
				} else {
					reStr += '\\{';
					isStartOfPath = false;
				}
				return true;
			}
			case '}':
				if (inGroup) {
					inGroup--;
					if (!inGroup && i !== len - 1) braceBranches = undefined;
					closeGroup(la);
					if (la === '+') {
						reStr += '+';
						i++;
					}
				} else reStr += '\\}';
				isStartOfPath = false;
				return true;
			default:
				return false;
		}
	}

	const directoryGlobstar = '(?:[^/.][^/]*/)*';
	const terminalGlobstar = directoryGlobstar + '(?:[^/.][^/]*)?';

	function endsAlternative(next: string | undefined) {
		return (
			next === '|' ||
			(inGroup > 0 && (next === ',' || next === '}')) ||
			(inParens > 0 && next === ')')
		);
	}

	function parseSeparator(c: string, la: string | undefined) {
		switch (c) {
			case '|':
				nextBranch();
				if (!inGroup && !inParens) {
					if (gitignore) {
						(branches ??= []).push(pattern.slice(patternStart, offset + i));
						patternStart = offset + i + 1;
						return true;
					}
					hasTopLevelAlternation = true;
				}
				if (gitignore && glob[i - 1] === '/') reStr += '?';
				reStr += '|';
				return true;
			case ',':
				if (inGroup) {
					if (braceBranches && inGroup === 1 && !inParens) {
						braceBranches.push(glob.slice(braceStart, i));
						braceStart = i + 1;
					}
					nextBranch();
					reStr += '|';
				} else {
					reStr += '\\' + c;
					isStartOfPath = false;
				}
				return true;
			case '/':
				if (i > 0 && la === '*' && glob[i + 2] === '*') {
					const next = glob[i + 3];
					if (next === undefined) reStr += '(?:/|$)';
					else if (!inQuotes && endsAlternative(next)) {
						reStr += `(?:/${terminalGlobstar})?`;
						lastSeparator = i;
						i += 2;
					} else reStr += '/';
				} else reStr += '/';
				isStartOfPath = true;
				return true;
			default:
				return false;
		}
	}

	function applyReplacements(changes: Replacement[]) {
		let result = '';
		let offset = 0;
		for (const { start, end, replacement } of changes) {
			result += reStr.slice(offset, start) + replacement;
			offset = end;
		}
		return result + reStr.slice(offset);
	}

	function groupAlternatives() {
		const result = applyReplacements(pendingTerminals);
		return hasTopLevelAlternation ? `(?:${result})` : result;
	}

	function startsAlternative() {
		const prev = glob[i - 1];
		return (
			prev === '|' ||
			(inParens > 0 && prev === '(') ||
			(inGroup > 0 && (prev === '{' || prev === ','))
		);
	}

	function parseDoubleStar() {
		const next = glob[i + 2];
		const boundary = directoryEnd === i - 1 && endsGlobstarSegment(next)
			? 'segment'
			: currentBoundary();
		const root = boundary === 'root';
		const terminal = boundary !== 'embedded' && (!next || endsAlternative(next));
		if (next === '/' && boundary !== 'embedded') {
			if (root) reStr += '/?';
			const afterSlash = glob[i + 3];
			const directoryOnly = !afterSlash || (!gitignore && endsAlternative(afterSlash));
			if (directoryOnly && !groupBoundaries.length) reStr += directoryGlobstar;
			else {
				const start = reStr.length;
				reStr += '(?:[^/.][^/]*(?:/|$))*';
				if (directoryOnly)
					pendingTerminals.push({ start, end: reStr.length, replacement: directoryGlobstar });
			}
			i += 2;
			return;
		}
		if (terminal && !groupBoundaries.length) {
			if (root) reStr += '/?';
			reStr += terminalGlobstar;
		} else {
			if (!i) reStr += '/?';
			const start = reStr.length;
			reStr += boundary !== 'embedded'
				? `(?:[^./][^/]*)${next ? '?(?:/$)?' : '/?'}`
				: `[^/]*${next ? '(?:/$)?' : '/?'}`;
			if (terminal)
				pendingTerminals.push({
					start,
					end: reStr.length,
					replacement: (root ? '/?' : '') + terminalGlobstar,
				});
		}
		i++;
	}

	function parseStar(la: string | undefined) {
		if (inQuotes) {
			reStr += '\\*';
			isStartOfPath = false;
			return;
		}
		if (la === '(') return;
		if (la === '*') return parseDoubleStar();
		const directStart = glob[i - 1] === '/' || !glob[i - 1];
		const segmentStar = segmentChar + '*';
		if (la === '/') {
			reStr += segmentStar + '/';
			i++;
			return;
		}
		if (directStart && !la) reStr += '[^./][^/]*/?';
		else {
			if (directStart) reStr += segmentStar;
			else if (groupEnd === i - 1) reStr += `(?:${segmentChar}[^/]*)?`;
			else reStr += startsAlternative() ? segmentStar : '[^/]*';
			reStr += la ? '(?:/$)?' : '/?';
		}
		isStartOfPath = false;
	}

	while (i < len) {
		const c = glob[i];
		if (c === undefined) break;
		const la = glob[i + 1];

		if (
			!parsePunctuation(c, la) &&
			!parseModifier(c, la) &&
			!parseGroup(c, la) &&
			!parseSeparator(c, la)
		) {
			if (c === '*') parseStar(la);
			else {
				reStr += c;
				isStartOfPath = false;
			}
		}
		if (glob[i] === '/') lastSeparator = i;
		i++;
	}

	function finishAlternatives() {
		if (branches) branches.push(pattern.slice(patternStart));
		else if (braceBranches?.length && !inGroup) {
			braceBranches.push(glob.slice(braceStart, -1));
			branches = braceBranches;
			braceList = true;
		}
		return branches;
	}

	const alternatives = finishAlternatives();
	if (alternatives) return compileAlternatives(alternatives, options, fullPath, braceList);

	// --- gitignore postprocessing / anchoring ---
	const effectiveMatchBase =
		!anchoredToRoot && (matchBase || (gitignore && !glob.includes('/')));

	const prefix = effectiveMatchBase
		? fullPath
			? '(?:[\\s\\S]*/)?'
			: '(?:^|/)'
		: '^';

	const literalName = gitignore && isLiteralName(glob, hasRange);
	const suffix = dirOnly || literalName ? '(?:/[\\s\\S]*)?$' : '/?$';

	return `${prefix}${groupAlternatives()}${suffix}`;
}

/**
 * This function `globToRegex` serves as the main public API for converting glob patterns into regular expressions.
 * It handles both single and multiple glob patterns (passed as a string or an array).
 * Additional options can be provided to customize the behavior, such as `matchBase` for basename-only matching.
 * The resulting regular expression is constructed by calling `globToRegexString` for each pattern.
 * An error is thrown if the generated regular expression is invalid.
 */
export function globToRegex(
	glob: string | readonly string[],
	options: Options = {},
) {
	if (Array.isArray(glob) && glob.length === 0) return /(?!)/;

	const reStr =
		typeof glob === 'string'
			? globToRegexString(prepareGlob(glob, options.gitignore, 0), options)
			: compileArray(glob, options);

	return createRegex(reStr, glob);
}

function createRegex(reStr: string, glob: string | readonly string[]) {
	try {
		return new RegExp(reStr);
	} catch (e) {
		throw new Error(`Invalid glob "${glob}" (${reStr})`, { cause: e });
	}
}

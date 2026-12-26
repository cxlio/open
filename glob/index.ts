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

function prepareGlob(glob: string, gitignore: boolean | undefined) {
	if (!gitignore)
		return { glob, anchoredToRoot: false, dirOnly: false, matchesNothing: false };
	if (glob[0] === '#' && glob[1] !== '\\')
		return { glob, anchoredToRoot: false, dirOnly: false, matchesNothing: true };
	while (glob.length > 0 && glob.endsWith(' ') && !glob.endsWith('\\ '))
		glob = glob.slice(0, -1);
	if (/^\/*$/.test(glob))
		return { glob, anchoredToRoot: false, dirOnly: false, matchesNothing: true };
	glob = glob.replace(/\\ $/, ' ');

	const anchoredToRoot = glob.startsWith('/');
	if (anchoredToRoot) glob = glob.slice(1);
	const dirOnly = glob.endsWith('/');
	if (dirOnly) glob = glob.slice(0, -1);

	return { glob, anchoredToRoot, dirOnly, matchesNothing: false };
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
	glob: string,
	{ matchBase, gitignore }: Options = {},
	inNegation = false,
): string {
	const prepared = prepareGlob(glob, gitignore);
	if (prepared.matchesNothing) return '(?!)';
	glob = prepared.glob;
	const { anchoredToRoot, dirOnly } = prepared;

	const len = glob.length;
	let reStr = '';
	let inGroup = 0;
	let inParens = 0;
	let hasTopLevelAlternation = false;
	let lastSeparator = -1;
	let inQuotes = false;
	let isStartOfPath = true;
	const parensMod: (string | number)[] = [];

	if (!len) return '[\\s\\S]*';

	function matchBrackets(start: number) {
		const negated = gitignore && (glob[start] === '!' || glob[start] === '^');
		const excludesSlash = negated || glob[start] === '^';
		if (negated) start++;
		let result = negated ? '^' : '';
		let hasSlash = false;
		let a: number;

		for (a = start; a < len; a++) {
			const ch = glob[a];
			if (ch === ']' && glob[a - 1] !== '\\') {
				if (a === start) result += '\\]';
				else {
					result += ']';
					if (glob[a + 1] === '+') {
						if (negated && !hasSlash)
							return [a + 1, `${reStr}(?:(?!/)[${result})+`] as const;
						result += '+';
						a++;
					}
					break;
				}
			} else {
				if (ch === '/') {
					hasSlash = true;
					if (!excludesSlash) lastSeparator = a;
				}
				result += ch;
			}
		}

		if (a === len && negated && glob[start] === ']')
			return [a, '(?!)'] as const;

		return [a, `${reStr}${hasSlash ? '' : '(?!/)'}[${result}`] as const;
	}

	function matchParens(start: number) {
		const mod = glob[start - 1];
		if (mod === '*' && isStartOfPath) parensMod.push('^*');
		else if (mod === '*' || mod === '+' || mod === '?') parensMod.push(mod);
		else if (mod !== '!') parensMod.push('');
		if (!inParens) {
			let foundClosing = false;
			for (let a = start + 1; a < len; a++) {
				if (glob[a] === ')' && glob[a - 1] !== '\\') {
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
	const groupBoundaries: { boundary: Boundary; pending: number }[] = [];
	const pendingStars: { start: number; end: number; replacement: string }[] = [];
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
			pending: pendingStars.length,
		});
		branchStart = i + 1;
	}

	function closeGroup(next: string | undefined) {
		groupEnd = i;
		const group = groupBoundaries.pop();
		if (group && next && !endsAlternative(next))
			pendingStars.length = group.pending;
	}

	function parsePunctuation(c: string, la: string | undefined) {
		if (la === '(' && '@+?*!'.includes(c)) modifierIndex = i;
		switch (c) {
			case '.':
				if (inGroup && la === '.') {
					const prev = glob[i - 1];
					reStr =
						reStr.slice(0, reStr.length - 1) +
						`[${prev}-${glob[i + 2]}]`;
					i += 2;
				} else if (la !== '.') {
					if (la === '/' && (glob[i - 1] === '/' || !glob[i - 1])) {
						reStr += '(?:\\./)?';
						i++;
					} else reStr += '(?!\\.\\.)\\.';
				} else reStr += '\\.';
				isStartOfPath = false;
				return true;
			case '\\':
				reStr += la === '\\' ? '\\\\' : `\\${la}`;
				i++;
				isStartOfPath = false;
				return true;
			case '!':
				if (la === '(') {
					reStr += '(?:(?!';
					parensMod.push(i + 2);
				} else if (glob[i - 1]) {
					reStr += '\\!';
					isStartOfPath = false;
				} else {
					let negate = true;
					while (glob[i + 1] === '!') {
						negate = !negate;
						i++;
					}
					if (negate && i + 1 === len) return '(?!)';
					if (negate) {
						const positive = globToRegexString(
							glob.slice(i + 1) + (dirOnly ? '/' : ''),
							{ matchBase, gitignore },
							true,
						);
						return `^(?:(?!${positive}).*)$`;
					}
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

	const segmentChar = '(?!(?<=^|/)[.])[^/]';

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
					closeGroup(la);
					if (typeof mod === 'number') {
						const sep = isEndOfPath(i) ? '(?:/|$)' : '';
						const wildcard = lastSeparator >= mod ? '.*' : '[^/]*';
						reStr += `)${sep})${wildcard})`;
					} else if (mod === '^*') reStr += isEndOfPath(i) ? ')+' : ')*';
					else reStr += `)${mod}`;
				} else {
					reStr += '\\)';
					isStartOfPath = false;
				}
				return true;
			case '[':
				[i, reStr] = matchBrackets(i + 1);
				return true;
			case ']':
				reStr += '\\]';
				isStartOfPath = false;
				return true;
			case '{': {
				let found = false;
				for (let a = i + 1; a < len && glob[a] !== '}'; a++)
					if (
						glob[a] === ',' ||
						(glob[a] === '.' && glob[a + 1] === '.')
					) {
						inGroup++;
						openGroup();
						found = true;
						reStr += '(?:';
						break;
					}
				if (!found) {
					reStr += '\\{';
					isStartOfPath = false;
				}
				return true;
			}
			case '}':
				if (inGroup) {
					inGroup--;
					closeGroup(la);
					reStr += ')';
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
				branchStart = i + 1;
				if (!inGroup && !inParens) hasTopLevelAlternation = true;
				reStr += gitignore && glob[i - 1] === '/' ? '?|' : '|';
				return true;
			case ',':
				if (inGroup) {
					branchStart = i + 1;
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

	function groupAlternatives() {
		let result = '';
		let offset = 0;
		for (const { start, end, replacement } of pendingStars) {
			result += reStr.slice(offset, start) + replacement;
			offset = end;
		}
		result += reStr.slice(offset);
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

	function parseDoubleStar(directStart: boolean) {
		const next = glob[i + 2];
		const boundary = currentBoundary();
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
					pendingStars.push({ start, end: reStr.length, replacement: directoryGlobstar });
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
			reStr += directStart
				? `(?:[^./][^/]*)${next ? '?(?:/$)?' : '/?'}`
				: `[^/]*${next ? '(?:/$)?' : '/?'}`;
			if (terminal)
				pendingStars.push({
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
		const directStart = glob[i - 1] === '/' || !glob[i - 1];
		if (la === '*') return parseDoubleStar(directStart);
		const segmentStar = segmentChar + '*';
		if (la === '/') {
			reStr += segmentStar + '/';
			i++;
			return;
		}
		if (directStart)
			reStr +=
				la === '.'
					? '(?:[^./][^/]*)(?:/$)?'
					: `(?:[^./][^/]*)${la ? '?(?:/$)?' : '/?'}`;
		else {
			if (groupEnd === i - 1) reStr += `(?:${segmentChar}[^/]*)?`;
			else reStr += startsAlternative() ? segmentStar : '[^/]*';
			reStr += la ? '(?:/$)?' : '/?';
		}
		isStartOfPath = false;
	}

	while (i < len) {
		const c = glob[i];
		if (c === undefined) break;
		const la = glob[i + 1];

		const punctuation = parsePunctuation(c, la);
		if (typeof punctuation === 'string') return punctuation;
		if (
			!punctuation &&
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

	// --- gitignore postprocessing / anchoring ---
	const effectiveMatchBase =
		!!matchBase || (gitignore && !anchoredToRoot && !glob.includes('/'));

	const prefix = effectiveMatchBase
		? inNegation
			? '(?:[\\s\\S]*/)?'
			: '(?:^|/)'
		: '^';

	const bareLiteral = gitignore && !/[/\\*?[(|{"]/.test(glob);
	const suffix = dirOnly || bareLiteral ? '(?:/.*)?$' : '/?$';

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
	options?: Options,
) {
	if (Array.isArray(glob) && glob.length === 0) return /(?!)/;

	const reStr =
		typeof glob === 'string'
			? globToRegexString(glob, options)
			: `(?:${glob.map(g => globToRegexString(g, options)).join('|')})`;

	try {
		return new RegExp(reStr);
	} catch (e) {
		throw new Error(`Invalid glob "${glob}" (${reStr})`, { cause: e });
	}
}

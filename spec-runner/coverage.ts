import type {
	CoverageRange,
	FunctionCoverage,
	TestCoverage,
} from './report.js';

function mergeRanges(
	records: readonly FunctionCoverage[],
	root: CoverageRange,
) {
	const boundaries = new Map<number, Map<number, number>>();
	const offsets = new Set<number>();

	function addDelta(start: number, end: number, delta: number) {
		let ends = boundaries.get(start);
		if (!ends) boundaries.set(start, (ends = new Map<number, number>()));
		ends.set(end, (ends.get(end) ?? 0) + delta);
	}

	let calls = 0;
	for (const { ranges } of records) {
		const [first, ...blocks] = ranges;
		if (!first) continue;
		calls += first.count;
		const parents = [first];
		for (const range of blocks) {
			let parent = parents.at(-1);
			while (parent && parent.endOffset <= range.startOffset) {
				parents.pop();
				parent = parents.at(-1);
			}
			const { startOffset, endOffset } = range;
			const delta = range.count - (parent?.count ?? 0);
			if (delta && endOffset > startOffset) {
				offsets.add(startOffset);
				offsets.add(endOffset);
				addDelta(startOffset, endOffset, delta);
			}
			parents.push(range);
		}
	}

	const whole = { ...root, count: calls };
	const merged = [whole];
	const parents = [whole];
	for (const start of [...offsets].sort((a, b) => a - b)) {
		const ends = boundaries.get(start);
		if (!ends) continue;
		let parent = parents.at(-1);
		while (parent && parent.endOffset <= start) {
			parents.pop();
			parent = parents.at(-1);
		}
		for (const [end, delta] of [...ends].sort(([a], [b]) => b - a)) {
			if (!parent || !delta) continue;
			const clippedEnd = Math.min(end, parent.endOffset);
			if (clippedEnd < end) addDelta(clippedEnd, end, delta);
			if (parent.startOffset === start && parent.endOffset === clippedEnd)
				parent.count += delta;
			else {
				parent = {
					startOffset: start,
					endOffset: clippedEnd,
					count: parent.count + delta,
				};
				parents.push(parent);
				merged.push(parent);
			}
		}
	}
	return merged;
}

export function mergeScriptFunctions(
	scripts: readonly Pick<TestCoverage, 'functions'>[],
): FunctionCoverage[] {
	const functions = new Map<string, FunctionCoverage[]>();
	for (const script of scripts)
		for (const fn of script.functions) {
			const root = fn.ranges[0];
			if (!root) continue;
			const key = `${root.startOffset}:${root.endOffset}`;
			const matches = functions.get(key);
			if (matches) matches.push(fn);
			else functions.set(key, [fn]);
		}

	const merged: FunctionCoverage[] = [];
	for (const matches of functions.values()) {
		const blocks = matches.filter(fn => fn.isBlockCoverage);
		const records = blocks.length ? blocks : matches;
		const first = records[0];
		const root = first?.ranges[0];
		if (first && root)
			merged.push(
				records.length === 1
					? first
					: { ...first, ranges: mergeRanges(records, root) },
			);
	}
	return merged.sort(
		({ ranges: [a] }, { ranges: [b] }) =>
			a && b ? a.startOffset - b.startOffset || b.endOffset - a.endOffset : 0,
	);
}

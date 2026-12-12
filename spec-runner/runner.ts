import runNode from './runner-node.js';
import runPuppeteer from './runner-puppeteer.js';

import type { SpecRunner } from './index.js';

export function run(options: SpecRunner) {
	if (options.node && (options.additionalEntries?.length || options.concurrency !== undefined))
		throw new Error('Multiple entries and --concurrency require the browser runner.');
	const controller = new AbortController();
	const hardTimeout = Math.min(options.hardTimeout ?? 60_000, 60_000);
	const deadline = performance.now() + hardTimeout;
	const timeoutId = setTimeout(() => {
		const error = new Error(
			`Spec runner timed out after ${hardTimeout / 1000} seconds`,
		);
		if (options.node) throw error;
		controller.abort(error);
	}, hardTimeout);
	const runner = options.node
		? runNode(options)
		: runPuppeteer(options, {
				signal: controller.signal,
				watchdog: deadline,
				stalled: deadline - Math.min(5000, hardTimeout / 4),
			});
	return runner.finally(() => {
		clearTimeout(timeoutId);
		controller.signal.throwIfAborted();
	});
}

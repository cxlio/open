import { spec } from '@cxl/spec';
import { observable, shareLatest, subject } from '../index.js';

function record(events: unknown[]) {
	return {
		next: (value: number) => events.push(value),
		error: (error: unknown) => events.push(error),
		complete: () => events.push('complete'),
	};
}

export default spec('shareLatest', it => {
	it.should('keep sharing after an unhandled listener failure', a => {
		const source = subject<number>();
		let starts = 0;
		let stops = 0;
		const shared = observable<number>(subscriber => {
			starts++;
			subscriber.signal.subscribe(() => stops++);
			source.subscribe(subscriber);
		}).pipe(shareLatest());
		const failure = new Error('listener');
		let calls = 0;
		shared.subscribe(() => {
			calls++;
			throw failure;
		});
		const current: unknown[] = [];
		const late: unknown[] = [];
		shared.subscribe(record(current));

		const timers = globalThis as typeof globalThis & {
			setTimeout: (fn: () => void) => number;
		};
		const original = timers.setTimeout;
		const reports: (() => void)[] = [];
		try {
			timers.setTimeout = fn => reports.push(fn);
			source.next(1);
			source.next(2);
			shared.subscribe(record(late));
			source.complete();
		} finally {
			timers.setTimeout = original;
		}

		a.equal(calls, 1);
		a.equalValues(current, [1, 2, 'complete']);
		a.equalValues(late, [2, 'complete']);
		a.equal(starts, 1);
		a.equal(stops, 1);
		a.equal(reports.length, 1);
		let reported: unknown;
		try {
			reports[0]?.();
		} catch (error) {
			reported = error;
		}
		a.equal(reported, failure);
	});

	it.should('replay the latest value before the original source error', a => {
		const source = subject<number>();
		const shared = source.pipe(shareLatest());
		const failure = new Error('source');
		const current: unknown[] = [];
		const late: unknown[] = [];
		shared.subscribe(record(current));
		source.next(1);
		source.next(2);
		source.error(failure);
		shared.subscribe(record(late));

		a.equalValues(current, [1, 2, failure]);
		a.equalValues(late, [2, failure]);
		a.equal(current[2], failure);
		a.equal(late[1], failure);
	});
});

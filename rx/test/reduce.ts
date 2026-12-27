import { cold, expectLog } from './util.js';
import { reduce, subject, type Subscriber } from '../index.js';
import { spec } from '@cxl/spec';

export default spec('reduce', a => {
	a.should('reduce', a => {
		const values = {
			a: '1',
			b: '3',
			c: '5',
			x: '9',
		};
		const e1 = cold('--a--b--c--|', values);
		const e1subs = '^          !';
		const expected = '-----------(9|)';

		const reduceFunction = function (o: number, x: string) {
			return o + +x;
		};

		expectLog(a, e1.pipe(reduce(reduceFunction, 0)), expected);
		a.equal(e1.subscriptions, e1subs);
	});

	a.should('reduce with seed', a => {
		const e1 = cold('--a--b--|');
		const e1subs = '^       !';
		const expected = '--------(nab|)';

		const seed = 'n';
		const reduceFunction = function (o: string, x: string) {
			return o + x;
		};

		expectLog(a, e1.pipe(reduce(reduceFunction, seed)), expected);
		a.equal(e1.subscriptions, e1subs);
	});

	for (const mode of ['complete', 'next', 'both'])
		a.should(`serialize reentrant ${mode}`, a => {
			const source = subject<number>();
			const calls: number[][] = [];
			const events: (number | string)[] = [];
			const sub = source
				.pipe(
					reduce((acc, value: number, index) => {
						calls.push([acc, value, index]);
						if (value === 2) {
							if (mode !== 'complete') source.next(4);
							if (mode !== 'next') source.complete();
						}
						return acc + value;
					}, 0),
				)
				.subscribe({
					next: value => events.push(value),
					complete: () => events.push('done'),
				});

			source.next(1);
			source.next(2);
			if (mode === 'next') source.complete();

			const expected = [[0, 1, 0], [1, 2, 1]];
			if (mode !== 'complete') expected.push([3, 4, 2]);
			a.equalValues(calls, expected);
			a.equalValues(events, [mode === 'complete' ? 3 : 7, 'done']);
			a.ok((sub as Subscriber<number>).closed);
		});

	for (const mode of ['cancel', 'source error', 'reducer error'])
		a.should(`discard pending values on ${mode}`, a => {
			const source = subject<number>();
			const failure = new Error(mode);
			const calls: number[] = [];
			const events: unknown[] = [];
			const result = source.pipe(
				reduce((acc, value: number) => {
					calls.push(value);
					if (value === 1) {
						source.next(2);
						if (mode === 'cancel') sub.unsubscribe();
						else if (mode === 'source error') source.error(failure);
						else throw failure;
					}
					return acc + value;
				}, 0),
			);
			const sub = result.subscribe({
				next: value => events.push(value),
				complete: () => events.push('done'),
				error: error => events.push(error),
			});

			source.next(1);
			a.ok((sub as Subscriber<number>).closed);
			a.equalValues(calls, [1]);
			a.equalValues(events, mode === 'cancel' ? [] : [failure]);
			if (mode !== 'source error') {
				result.subscribe(value => events.push(value));
				source.next(3);
				source.complete();
				a.equal(events.at(-1), 3);
			}
		});

	a.should('propagate a queued reducer error after source completion', a => {
		const source = subject<number>();
		const failure = new Error('queued');
		const events: unknown[] = [];
		source
			.pipe(
				reduce((acc, value: number) => {
					if (value === 2) throw failure;
					source.next(2);
					source.complete();
					return acc + value;
				}, 0),
			)
			.subscribe({
				next: value => events.push(value),
				complete: () => events.push('done'),
				error: error => events.push(error),
			});

		source.next(1);
		a.equal(events.length, 1);
		a.equal(events[0], failure);
	});
});

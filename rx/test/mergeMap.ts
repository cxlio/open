import { cold, expectLog } from './util.js';
import { defer, mergeMap, of, from, subject, finalize, type Subscription, type Signal } from '../index.js';
import { spec } from '@cxl/spec';

function arrayRepeat<T>(value: T, times: number) {
	const results = [];
	for (let i = 0; i < times; i++) {
		results.push(value);
	}
	return from(results);
}

export default spec('mergeMap', it => {
	it.should('keep downstream cancellation registrations bounded while open', a => {
		const outer = subject<number>();
		let count = 0;
		let ordered = true;
		const sub: Subscription & { signal?: Signal } = outer.pipe(mergeMap(x => of(x))).subscribe(x => {
			if (x !== count++) ordered = false;
		});
		a.ok(sub.signal);
		let registrations = 0;
		if (sub.signal) {
			const listen = sub.signal.subscribe.bind(sub.signal);
			sub.signal.subscribe = listener => {
				registrations++;
				return listen(listener);
			};
		}
		for (let i = 0; i < 10000; i++) outer.next(i);
		a.ok(ordered);
		a.equal(count, 10000);
		a.equal(registrations, 0);
		sub.unsubscribe();
	});

	it.should('cancel only unfinished work on unsubscribe', a => {
		const outer = subject<number>();
		const first = subject<number>();
		const second = subject<number>();
		const stopped: string[] = [];
		const values: number[] = [];
		const sub = outer.pipe(
			finalize(() => stopped.push('outer')),
			mergeMap(i => (i ? second : first).pipe(
				finalize(() => stopped.push(i ? 'second' : 'first')),
			)),
		).subscribe(x => values.push(x));

		outer.next(0);
		outer.next(1);
		first.complete();
		a.equalValues(stopped, ['first']);
		second.next(2);
		sub.unsubscribe();
		sub.unsubscribe();
		second.next(3);
		a.equalValues(values, [2]);
		a.equalValues(stopped.sort(), ['first', 'outer', 'second']);
	});

	it.should('finish cancellation when an inner teardown throws', a => {
		const outer = subject<number>();
		const stopped: number[] = [];
		const sub = outer.pipe(
			finalize(() => stopped.push(0)),
			mergeMap(i => subject<number>().pipe(finalize(() => {
				stopped.push(i);
				if (i === 1) throw 'teardown';
			}))),
		).subscribe();
		outer.next(1);
		outer.next(2);
		a.throws(() => sub.unsubscribe(), 'teardown');
		sub.unsubscribe();
		a.equalValues(stopped, [0, 1, 2]);
	});

	it.should('cancel a sibling when an inner fails', a => {
		const first = subject<number>();
		const second = subject<number>();
		let stops = 0;
		const errors: unknown[] = [];
		of(first, second.pipe(finalize(() => stops++)))
			.pipe(mergeMap(inner => inner))
			.subscribe({ error: e => errors.push(e) });
		first.error('failed');
		a.equalValues(errors, ['failed']);
		a.equal(stops, 1);
	});

	it.should('complete once after the last active inner finishes', a => {
		const first = subject<number>();
		const second = subject<number>();
		let completions = 0;
		of(first, second).pipe(mergeMap(inner => inner)).subscribe({
			complete: () => completions++,
		});
		second.complete();
		a.equal(completions, 0);
		first.complete();
		a.equal(completions, 1);
	});

	it.should('map-and-flatten each item to an Observable', a => {
		const values = { x: '10', y: '30', z: '50' };
		const e1 = cold('--1-----3--5-------|', values);
		const e1subs = '^                  !';
		const e2 = cold('x-x-x|              ', { x: '10' });
		const expected = '--10-10-10-30-30503050-50---|';
		const result = e1.pipe(mergeMap(x => e2.map(i => +i * +x)));

		expectLog(a, result, expected);
		a.equal(e1.subscriptions, e1subs);
	});

	it.should('map and flatten an Array', a => {
		const source = of(1, 2, 3, 4).mergeMap(x => from([x + '!']));

		const expected = ['1!', '2!', '3!', '4!'];
		let completed = false;

		source.subscribe({
			next: x => {
				a.equal(x, expected.shift());
			},
			complete: () => {
				a.equal(expected.length, 0);
				completed = true;
			},
		});

		a.ok(completed);
	});

	it.should('support nested merges', a => {
		const results: (number | string)[] = [];

		of(1)
			.mergeMap(() => defer(() => of(2)))
			.mergeMap(() => defer(() => of(3)))

			.subscribe({
				next(value) {
					results.push(value);
				},
				complete() {
					results.push('done');
				},
			});

		a.equalValues(results, [3, 'done']);
	});

	it.should(
		'mergeMap many outer to many inner, and inner throws',
		a => {
			const e1 = cold('-a-------b-------c-------d-------|');
			const e1subs = '^                        !';
			const i1 = cold('----i---j---k---l-------#');
			const expected = '-----i---j---(ki)---(lj)---(ki)---#';
			const result = e1.mergeMap(() => i1);

			expectLog(a, result, expected);
			a.equal(e1.subscriptions, e1subs);
		},
	);

	it.should(
		'mergeMap many outer to many inner, inner never completes',
		a => {
			const e1 = cold('-a-------b-------c-------d-------|');
			const e1subs = '^                                !';
			const i1 = cold('----i---j---k---l-------------------------');
			const expected =
				'-----i---j---(ki)---(lj)---(ki)---(lj)---(ki)---(lj)---k---l-------------------------';

			const result = e1.mergeMap(() => i1);

			expectLog(a, result, expected);
			a.equal(e1.subscriptions, e1subs);
		},
	);

	it.should('mergeMap many outer to an array for each value', a => {
		const e1 = cold('2-----4--------3--------2-------|');
		const e1subs = '^                               !';
		const expected = '(22)-----(4444)--------(333)--------(22)-------|';

		const source = e1.mergeMap(value => arrayRepeat(value, +value));

		expectLog(a, source, expected);
		a.equal(e1.subscriptions, e1subs);
	});

	it.should('handle an empty source Observable', a => {
		const e1 = cold('|');
		const e1subs = '(^!)';
		const expected = '|';

		const result = e1.pipe(mergeMap(() => of('value')));

		expectLog(a, result, expected);
		a.equal(e1.subscriptions, e1subs);
	});

	it.should('handle outer error', a => {
		const e1 = cold('#');
		const e1subs = '(^!)';
		const expected = '#';

		const result = e1.pipe(mergeMap(() => of('value')));

		expectLog(a, result, expected);
		a.equal(e1.subscriptions, e1subs);
	});

	it.should('handle inner error', a => {
		const e1 = cold('-1-|');
		const e1subs = '^!';
		const i1 = cold('#');
		const expected = '-#';

		const result = e1.pipe(mergeMap(() => i1));

		expectLog(a, result, expected);
		a.equal(e1.subscriptions, e1subs);
	});

	it.should('handle a synchronous inner Observable', a => {
		const source = of(1, 2, 3).mergeMap(x => of(x * 10));

		const expected = [10, 20, 30];
		const results: number[] = [];

		source.subscribe({
			next: x => results.push(x),
			complete: () => {
				a.equalValues(results, expected);
			},
		});
	});

	it.should('handle project function that throws', a => {
		const e1 = cold('--1--|');
		const e1subs = '^ !';
		const expected = '--#';

		const result = e1.pipe(
			mergeMap(() => {
				throw new Error('Error!');
			}),
		);

		expectLog(a, result, expected);
		a.equal(e1.subscriptions, e1subs);
	});

	it.should('handle inner Observable that completes immediately', a => {
		const e1 = cold('1---2---|');
		const e1subs = '^       !';
		const i1 = cold('|');
		const expected = '--------|';

		const result = e1.pipe(mergeMap(() => i1));

		expectLog(a, result, expected);
		a.equal(e1.subscriptions, e1subs);
	});
});

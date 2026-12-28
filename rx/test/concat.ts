import { cold, expectLog } from './util.js';
import { Observable, Subject, type Subscriber, concat, of, throwError } from '../index.js';
import { spec } from '@cxl/spec';

export default spec('concat', it => {
	it.should('finish 10,000 synchronous sources in order before returning', a => {
		const sources = Array.from({ length: 10000 }, (_, i) => of(i));
		let count = 0;
		let ordered = true;
		let errors = 0;
		let completions = 0;

		concat(...sources).subscribe({
			next(value) {
				if (value !== count++) ordered = false;
			},
			error: () => errors++,
			complete: () => completions++,
		});

		a.equal(errors, 0);
		a.equal(count, sources.length);
		a.ok(ordered);
		a.equal(completions, 1);
	});

	it.should('wait for completion before subscribing to a synchronous tail', a => {
		const pending = new Subject<number>();
		let subscriptions = 0;
		const tail = new Observable<number>(subscriber => {
			subscriptions++;
			subscriber.complete();
		});

		concat(of(0), pending, tail, tail).subscribe();
		a.equal(subscriptions, 0);
		pending.complete();
		a.equal(subscriptions, 2);
	});

	it.should('advance when deferred completion cleanup throws', a => {
		const failure = new Error('cleanup');
		const values: number[] = [];
		let finish!: () => void;
		let cleanups = 0;
		let subscriptions = 0;
		let errors = 0;
		let completions = 0;
		let caught: unknown;
		const first = new Observable<number>(subscriber => {
			finish = subscriber.complete;
			subscriber.signal.subscribe(() => {
				cleanups++;
				throw failure;
			});
			subscriber.next(1);
		});
		const tail = new Observable<number>(subscriber => {
			subscriptions++;
			subscriber.next(2);
			subscriber.complete();
		});
		const sub = concat(first, tail).subscribe({
			next: value => values.push(value),
			error: () => errors++,
			complete: () => completions++,
		});

		try {
			finish();
		} catch (err) {
			caught = err;
		}
		a.equal(caught, failure);
		a.equal(cleanups, 1);
		a.equal(subscriptions, 1);
		a.equalValues(values, [1, 2]);
		a.equal(errors, 0);
		a.equal(completions, 1);
		a.ok((sub as Subscriber<number>).closed);
	});

	it.should('preserve the first cleanup failure across resumed advancement', a => {
		const failure = new Error('first');
		const events: string[] = [];
		let finish!: () => void;
		const first = new Observable<number>(subscriber => {
			finish = subscriber.complete;
			subscriber.signal.subscribe(() => {
				events.push('first');
				throw failure;
			});
		});
		const middle = new Observable<number>(subscriber => {
			subscriber.signal.subscribe(() => {
				events.push('middle');
				throw new Error('middle');
			});
			subscriber.complete();
		});
		const sub = concat(first, middle, of(3)).subscribe({
			next: value => events.push(String(value)),
			error: () => events.push('error'),
			complete: () => events.push('done'),
		});

		let caught: unknown;
		try {
			finish();
		} catch (error) {
			caught = error;
		}
		a.equal(caught, failure);
		a.equalValues(events, ['first', 'middle', '3', 'done']);
		a.ok((sub as Subscriber<number>).closed);
	});

	for (const mode of ['sync', 'pending', 'cancel', 'throw']) {
		it.should(`handle synchronous cleanup failure after a deferred source: ${mode}`, a => {
			const failure = new Error('cleanup');
			const first = new Subject<number>();
			const values: number[] = [];
			let cleanups = 0;
			let subscriptions = 0;
			let errors = 0;
			let completions = 0;
			let finish!: () => void;
			const middle = new Observable<number>(subscriber => {
				subscriber.signal.subscribe(() => {
					cleanups++;
					if (mode === 'cancel') sub.unsubscribe();
					throw failure;
				});
				subscriber.next(2);
				subscriber.complete();
			});
			const tail = new Observable<number>(subscriber => {
				subscriptions++;
				subscriber.next(3);
				if (mode === 'pending') finish = subscriber.complete;
				else subscriber.complete();
			});
			const sub = concat(first, middle, tail).subscribe({
				next: value => values.push(value),
				error: () => errors++,
				complete() {
					completions++;
					if (mode === 'throw') throw new Error('completion');
				},
			});

			first.next(1);
			let caught: unknown;
			try {
				first.complete();
			} catch (error) {
				caught = error;
			}
			a.equal(caught, failure);
			a.equal(cleanups, 1);
			a.equal(subscriptions, mode === 'cancel' ? 0 : 1);
			if (mode === 'pending') {
				a.equal(completions, 0);
				finish();
			}
			a.equalValues(values, mode === 'cancel' ? [1, 2] : [1, 2, 3]);
			a.equal(errors, 0);
			a.equal(completions, mode === 'cancel' ? 0 : 1);
			a.ok((sub as Subscriber<number>).closed);
		});
	}

	it.should('skip the tail when cleanup cancels the subscription', a => {
		let finish!: () => void;
		let subscriptions = 0;
		const first = new Observable<number>(subscriber => {
			finish = subscriber.complete;
			subscriber.signal.subscribe(() => sub.unsubscribe());
		});
		const tail = new Observable<number>(() => subscriptions++);
		const sub = concat(first, tail).subscribe();

		finish();
		a.ok((sub as Subscriber<number>).closed);
		a.equal(subscriptions, 0);
	});

	it.should('skip later sources after error or cancellation', a => {
		let subscriptions = 0;
		const later = new Observable<number>(() => subscriptions++);
		const failure = new Error('failed');
		let caught: unknown;

		concat(of(0), throwError(failure), later).subscribe({
			error: err => (caught = err),
		});
		a.equal(caught, failure);
		a.equal(subscriptions, 0);

		concat(of(0), later).take(1).subscribe();
		a.equal(subscriptions, 0);
	});

	it.should(' emit elements from multiple sources', a => {
		const e1 = cold('-a-b-c-|');
		const e1subs = '^      !';
		const e2 = cold('-0-1-|');
		const e2subs = '       ^    !';
		const e3 = cold('-w-x-y-z-|');
		const e3subs = '            ^        !';
		const expected = '-a-b-c--0-1--w-x-y-z-|';

		const obs = concat(e1, e2, e3);

		expectLog(a, obs, expected);
		a.equal(e1.subscriptions, e1subs);
		a.equal(e2.subscriptions, e2subs);
		a.equal(e3.subscriptions, e3subs);

		// Run Again
		expectLog(a, obs, expected);
	});

	it.should('concat the same cold observable multiple times', a => {
		const inner = cold('--i-j-k-l-|');
		const innersubs = '^         (!^)         (!^)         (!^)         !';
		const expected = '--i-j-k-l---i-j-k-l---i-j-k-l---i-j-k-l-|';

		const result = concat(inner, inner, inner, inner);

		expectLog(a, result, expected);
		a.equal(inner.subscriptions, innersubs);
	});

	it.should('not complete if first source does not complete', a => {
		const e1 = cold('-');
		const e1subs = '^';
		const e2 = cold('--|');
		const e2subs = '';
		const expected = '-';

		expectLog(a, concat(e1, e2), expected);
		a.equal(e1.subscriptions, e1subs);
		a.equal(e2.subscriptions, e2subs);
	});

	it.should(
		'raise error when first source is empty, second source raises error',
		a => {
			const e1 = cold('--|');
			const e1subs = '^ !';
			const e2 = cold('----#');
			const e2subs = '  ^   !';
			const expected = '------#';

			expectLog(a, concat(e1, e2), expected);
			a.equal(e1.subscriptions, e1subs);
			a.equal(e2.subscriptions, e2subs);
		},
	);

	it.should(
		'concat the same cold observable multiple times, but the result is unsubscribed early',
		a => {
			const innersubs = '^         (!^)   !';
			const inner = cold('--i-j-k-l-|');
			// const unsub = '---------------!';
			//const expected = '--i-j-k-l---i-j-';
			const expected = '--i-j-k-l---i-(j|)';
			const result = concat(inner, inner, inner, inner);

			expectLog(a, result.take(6), expected);
			a.equal(inner.subscriptions, innersubs);
		},
	);

	it.should('infer types when concatenating more than two sources', a => {
		const o1 = of<number>(1);
		const o2 = of<string>('a');
		const o3 = of<boolean>(true);
		const result = concat(o1, o2, o3);

		// `result` should be inferred as Observable<number | string | boolean>
		const expected: Observable<number | string | boolean> = result;
		a.ok(expected);
	});
});

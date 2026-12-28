import { from, observable, of, subject, type Observer, type Subscription } from '../index.js';
import { cold, expectLog } from './util.js';
import { spec } from '@cxl/spec';

export default spec('concatMap', it => {
	it.should('finish synchronous emissions before throwing cleanup failure', a => {
		const failure = new Error('cleanup failed');
		const events: unknown[] = [];
		let caught: unknown;
		try {
			of(1, 2)
				.concatMap(i =>
					observable<number>(subscriber => {
						subscriber.signal.subscribe(() => {
							if (i === 1) throw failure;
						});
						subscriber.next(i);
						subscriber.complete();
					}),
				)
				.subscribe({
					next: value => events.push(value),
					error: error => events.push(error),
					complete: () => events.push('complete'),
				});
		} catch (error) {
			caught = error;
		}
		a.equal(events.join(), '1,2,complete');
		a.ok(caught === failure);
	});

	it.should('preserve synchronous cleanup failure during cancellation', a => {
		const first = new Error('first');
		const second = new Error('second');
		const cleaned: number[] = [];
		const sub = of(1, 2)
			.concatMap(i =>
				observable<number>(subscriber => {
					subscriber.signal.subscribe(() => {
						cleaned.push(i);
						throw i === 1 ? first : second;
					});
					if (i === 1) subscriber.complete();
				}),
			)
			.subscribe();

		let caught: unknown;
		try {
			sub.unsubscribe();
		} catch (error) {
			caught = error;
		}
		a.equal(cleaned.join(), '1,2');
		a.ok(caught === first);
	});

	for (const mode of ['synchronous', 'pending', 'cancelled'])
		it.should(`resume after a late external teardown throws: ${mode}`, a => {
			const failure = new Error('external cleanup failed');
			const first = subject<number>();
			const third = subject<number>();
			const pending = mode !== 'synchronous';
			const cancelled = mode === 'cancelled';
			const projected: number[] = [];
			const values: number[] = [];
			const errors: unknown[] = [];
			let cleanups = 0;
			let completed = 0;
			const second = from<number>({
				subscribe(observer: Observer<number>) {
					observer.next?.(2);
					observer.complete?.();
					return {
						unsubscribe() {
							cleanups++;
							throw failure;
						},
					};
				},
			});
			const source = pending ? of(1, 2, 3, 4) : of(1, 2, 3);
			const sub: Subscription & { closed?: boolean } = source
				.concatMap(i => {
					projected.push(i);
					if (i === 1) return first;
					if (i === 2) return second;
					return i === 3 && pending ? third : of(i);
				})
				.subscribe({
					next: value => values.push(value),
					error: error => errors.push(error),
					complete: () => completed++,
				});

			let caught: unknown;
			try {
				first.complete();
			} catch (error) {
				caught = error;
			}
			a.ok(caught === failure);
			a.equal(projected.join(), '1,2,3');
			if (pending) {
				a.equal(completed, 0);
				a.ok(!sub.closed);
				if (cancelled) sub.unsubscribe();
				third.next(3);
				third.complete();
			}
			a.equal(cleanups, 1);
			a.equal(projected.join(), pending && !cancelled ? '1,2,3,4' : '1,2,3');
			a.equal(values.join(), cancelled ? '2' : pending ? '2,3,4' : '2,3');
			a.equal(errors.length, 0);
			a.equal(completed, cancelled ? 0 : 1);
			a.ok(sub.closed);
		});

	for (const mode of [
		'synchronous',
		'pending',
		'cancelled',
		'queued failure',
		'both failures',
	])
		it.should(`drain after cleanup throws: ${mode}`, a => {
			const failure = new Error('cleanup failed');
			const queuedFailure = new Error('queued cleanup failed');
			const pending = mode === 'pending' || mode === 'cancelled';
			let finish!: () => void;
			let cleanups = 0;
			const first = observable<number>(subscriber => {
				finish = subscriber.complete;
				subscriber.signal.subscribe(() => {
					cleanups++;
					if (mode !== 'queued failure') throw failure;
				});
			});
			const second = subject<number>();
			const projected: number[] = [];
			const values: number[] = [];
			const errors: unknown[] = [];
			let completed = 0;
			const sub: Subscription & { closed?: boolean } = of(1, 2, 3)
				.concatMap(i => {
					projected.push(i);
					if (i === 1) return first;
					if (i === 2 && pending) return second;
					if (i === 2 && (mode === 'queued failure' || mode === 'both failures'))
						return observable<number>(subscriber => {
							subscriber.signal.subscribe(() => {
								throw queuedFailure;
							});
							subscriber.next(i);
							subscriber.complete();
						});
					return of(i);
				})
				.subscribe({
					next: value => values.push(value),
					error: error => errors.push(error),
					complete: () => completed++,
				});

			let caught: unknown;
			try {
				finish();
			} catch (error) {
				caught = error;
			}
			a.ok(caught === (mode === 'queued failure' ? queuedFailure : failure));
			if (pending) {
				a.equal(projected.join(), '1,2');
				a.equal(completed, 0);
				if (mode === 'cancelled') sub.unsubscribe();
				second.next(2);
				second.complete();
			}

			const cancelled = mode === 'cancelled';
			a.equal(cleanups, 1);
			a.equal(projected.join(), cancelled ? '1,2' : '1,2,3');
			a.equal(values.join(), cancelled ? '' : '2,3');
			a.equal(errors.length, 0);
			a.equal(completed, cancelled ? 0 : 1);
			a.ok(sub.closed);
		});

	for (const failInner of [true, false])
		it.should(`preserve the first failure when finalize throws (inner failure: ${failInner})`, a => {
			const innerError = new Error('inner');
			const finalError = new Error('final');
			let finish!: () => void;
			let finalized = 0;
			const first = observable<number>(subscriber => {
				finish = subscriber.complete;
				subscriber.signal.subscribe(() => {
					if (failInner) throw innerError;
				});
			});
			of(1, 2)
				.concatMap(i => (i === 1 ? first : of(i)))
				.finalize(() => {
					finalized++;
					throw finalError;
				})
				.subscribe();

			let caught: unknown;
			try {
				finish();
			} catch (error) {
				caught = error;
			}
			a.ok(caught === (failInner ? innerError : finalError));
			a.equal(finalized, 1);
		});

	it.should('drain reentrant undefined values before completing', a => {
		const source = subject<number | undefined>();
		const values: (number | undefined)[] = [];
		let completed = 0;
		source.concatMap(value => {
			if (value === 1) {
				source.next(undefined);
				source.next(2);
				source.complete();
			}
			return of(value);
		}).subscribe({
			next: value => values.push(value),
			complete: () => completed++,
		});

		source.next(1);
		a.equal(values.length, 3);
		a.equal(values[0], 1);
		a.equal(values[1], undefined);
		a.equal(values[2], 2);
		a.equal(completed, 1);
	});

	for (const cancel of [false, true])
		it.should(`serialize individually released inners (cancel: ${cancel})`, a => {
			const input = Array.from({ length: 10000 }, (_, i) => i);
			const values: number[] = [];
			let finish!: () => void;
			let projected = 0;
			let cleaned = 0;
			let completed = 0;
			let serialized = true;
			const sub = from(input)
				.concatMap(i => {
					if (projected !== cleaned) serialized = false;
					projected++;
					return observable<number>(subscriber => {
						finish = subscriber.complete;
						subscriber.signal.subscribe(() => cleaned++);
						subscriber.next(i);
					});
				})
				.subscribe({
					next: value => values.push(value),
					complete: () => completed++,
				});

			const releases = cancel ? input.length / 2 : input.length;
			for (let i = 0; i < releases; i++) {
				if (projected !== i + 1 || completed) serialized = false;
				finish();
			}
			if (cancel) {
				a.equal(cleaned, releases);
				sub.unsubscribe();
				finish();
			}

			const expected = cancel ? releases + 1 : releases;
			a.ok(serialized);
			a.equal(projected, expected);
			a.equal(cleaned, expected);
			a.equal(values.length, expected);
			a.ok(values.every((value, i) => value === i));
			a.equal(completed, cancel ? 0 : 1);
		});

	it.should('drain 10000 queued values synchronously in order', a => {
		const gate = subject<number>();
		const values: number[] = [];
		const errors: unknown[] = [];
		let completed = 0;
		const sub: Subscription & { closed?: boolean } = from(
			Array.from({ length: 10001 }, (_, i) => i),
		)
			.concatMap(i => (i ? of(i) : gate))
			.subscribe({
				next: value => values.push(value),
				error: error => errors.push(error),
				complete: () => completed++,
			});

		gate.complete();

		a.equal(values.length, 10000);
		a.ok(values.every((value, i) => value === i + 1));
		a.equal(errors.length, 0);
		a.equal(completed, 1);
		a.ok(sub.closed);
	});

	it.should('pause draining at a second pending inner', a => {
		const first = subject<number>();
		const second = subject<number>();
		const projected: number[] = [];
		let completed = 0;
		of(0, 1, 2, 3, 4)
			.concatMap(i => {
				projected.push(i);
				if (i === 0) return first;
				return i === 2 ? second : of(i);
			})
			.subscribe({ complete: () => completed++ });

		first.complete();
		a.equal(projected.join(), '0,1,2');
		a.equal(completed, 0);
		second.complete();
		a.equal(projected.join(), '0,1,2,3,4');
		a.equal(completed, 1);
	});

	it.should('stop projecting queued values on cancellation', a => {
		const gate = subject<number>();
		const projected: number[] = [];
		const sub = of(0, 1, 2, 3)
			.concatMap(i => {
				projected.push(i);
				return i ? of(i) : gate;
			})
			.subscribe(() => sub.unsubscribe());

		gate.complete();
		a.equal(projected.join(), '0,1');
	});

	for (const state of ['completed', 'open'])
		it.should(`report a queued projection failure when the source is ${state}`, a => {
			const outer = subject<number>();
			const inner = subject<number>();
			const failure = new Error('projection failed');
			const projected: number[] = [];
			const events: unknown[] = [];
			let finalized = 0;
			const source = state === 'open' ? outer : of(1, 2, 3);
			const sub: Subscription & { closed?: boolean } = source
				.finalize(() => finalized++)
				.concatMap(n => {
					projected.push(n);
					if (n === 2) throw failure;
					return inner;
				})
				.subscribe({
					next: value => events.push(value),
					error: error => events.push(error),
					complete: () => events.push('complete'),
				});

			if (state === 'open') {
				outer.next(1);
				outer.next(2);
				outer.next(3);
			}
			inner.next(10);
			inner.complete();
			outer.next(4);

			a.ok(sub.closed);
			a.equal(finalized, 1);
			a.equal(projected.join(), '1,2');
			a.equal(events.length, 2);
			a.equal(events[0], 10);
			a.equal(events[1], failure);
		});

	it.should('report an immediate projection failure', a => {
		const failure = new Error('projection failed');
		const errors: unknown[] = [];
		const sub: Subscription & { closed?: boolean } = of(1, 2)
			.concatMap(() => {
				throw failure;
			})
			.subscribe({ error: error => errors.push(error) });

		a.ok(sub.closed);
		a.equal(errors.length, 1);
		a.equal(errors[0], failure);
	});

	it.should('map and concat inner observables sequentially', a => {
		const src = cold('-a-b-c-|');
		const srcSubs = '^      !';

		const innerA = cold('--1-2-|');
		const innerB = cold('--3-|');
		const innerC = cold('--4-5-6-|');

		// each inner subscribes only after the previous completes
		const innerASubs = ' ^     !';
		const innerBSubs = '       ^   !';
		const innerCSubs = '           ^       !';

		const expected = '---1-2---3---4-5-6-|';

		const result = src.concatMap(v => {
			switch (v) {
				case 'a':
					return innerA;
				case 'b':
					return innerB;
				default:
					return innerC;
			}
		});

		expectLog(a, result, expected);
		a.equal(src.subscriptions, srcSubs);
		a.equal(innerA.subscriptions, innerASubs);
		a.equal(innerB.subscriptions, innerBSubs);
		a.equal(innerC.subscriptions, innerCSubs);

		// Run again (cold observables should behave the same)
		expectLog(a, result, expected);
	});

	it.should(
		'not subscribe to later inners if the first inner never completes',
		a => {
			const src = cold('-a-b-|');
			const srcSubs = '^    !';

			const innerNever = cold('-'); // never completes
			const innerNeverSubs = ' ^';

			const innerLater = cold('--x-|');
			const innerLaterSubs = ''; // should never be subscribed

			const expected = '-----'; // only the innerNever tick keeps it alive; no completion

			const result = src.concatMap(v =>
				v === 'a' ? innerNever : innerLater,
			);

			expectLog(a, result, expected);
			a.equal(src.subscriptions, srcSubs);
			a.equal(innerNever.subscriptions, innerNeverSubs);
			a.equal(innerLater.subscriptions, innerLaterSubs);
		},
	);

	it.should(
		'raise error if an inner errors (and stop processing later values)',
		a => {
			const src = cold('-a-b-c-|');
			const srcSubs = '^      !';

			const ok = cold('--x-|');
			const okSubs = ' ^   !';

			const boom = cold('---#');
			const boomSubs = '     ^  !';

			const later = cold('--z-|');
			const laterSubs = ''; // never subscribed due to error

			const expected = '---x----#';

			const result = src.concatMap(v => {
				switch (v) {
					case 'a':
						return ok;
					case 'b':
						return boom;
					default:
						return later;
				}
			});

			expectLog(a, result, expected);
			a.equal(src.subscriptions, srcSubs);
			a.equal(ok.subscriptions, okSubs);
			a.equal(boom.subscriptions, boomSubs);
			a.equal(later.subscriptions, laterSubs);
		},
	);

	it.should(
		'unsubscribe active inner when the result is unsubscribed early',
		a => {
			const src = cold('-a-b-c-|');
			const srcSubs = '^    !';

			const inner = cold('--i-j-k-l-|');
			const innerSubs = ' ^   !'; // inner starts after `a`, then gets cut off by take()

			const expected = '---i-(j|)';

			const result = src.concatMap(() => inner);

			expectLog(a, result.take(2), expected);
			a.equal(src.subscriptions, srcSubs);
			a.equal(inner.subscriptions, innerSubs);
		},
	);

	/*it.should('infer types from mapping result', a => {
		const src = of<number>(1, 2, 3);

		const result = src.concatMap(n =>
			n % 2 ? of<string>('a') : of<boolean>(true),
		);

		// `result` should be inferred as Observable<string | boolean>
		const expected: Observable<string | boolean> = result;
		a.ok(expected);
	});*/
});

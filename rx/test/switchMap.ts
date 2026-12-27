import { cold, expectLog, logEvents, replaceValues } from './util.js';
import {
	be,
	concat,
	defer,
	finalize,
	type Observable,
	type Operator,
	observable,
	of,
	subject,
	switchMap,
	timer,
} from '../index.js';
import { spec } from '@cxl/spec';

export default spec('switchMap', it => {
	for (const handled of [true, false]) {
		it.should(`close on replacement cleanup failure after outer completion (handled: ${handled})`, a => {
			const source = subject<number>();
			const inner = subject<number>();
			const failure = new Error('cleanup');
			const errors: unknown[] = [];
			let projections = 0;
			let cleanups = 0;
			let completions = 0;
			let finalized = 0;
			source
				.switchMap(() => {
					projections++;
					return inner.pipe(
						finalize(() => {
							cleanups++;
							source.complete();
							throw failure;
						}),
					);
				})
				.pipe(finalize(() => finalized++))
				.subscribe({
					error: handled ? error => errors.push(error) : undefined,
					complete: () => completions++,
				});

			source.next(1);
			let thrown: unknown;
			try {
				source.next(2);
			} catch (error) {
				thrown = error;
			}
			a.equal(thrown, handled ? undefined : failure);
			a.equal(errors.length, handled ? 1 : 0);
			if (handled) a.equal(errors[0], failure);
			a.equal(finalized, 1);
			a.equal(completions, 0);
			a.equal(cleanups, 1);
			a.equal(projections, 1);
		});
	}

	for (const order of ['outer first', 'inner first', 'reentrant switch']) {
		it.should(`complete once despite failed inner cleanup: ${order}`, a => {
			const source = subject<number>();
			const latest = subject<number>();
			const failure = new Error('cleanup');
			const events: (number | string)[] = [];
			let finish!: () => void;
			let cleanups = 0;
			const first = observable<number>(subscriber => {
				finish = subscriber.complete;
				subscriber.signal.subscribe(() => {
					cleanups++;
					if (order === 'reentrant switch') source.next(2);
					throw failure;
				});
			});
			const result = source
				.switchMap(value => (value === 1 ? first : latest))
				.subscribe({
					next: value => events.push(value),
					complete: () => events.push('complete'),
				});

			source.next(1);
			if (order === 'outer first') source.complete();
			a.equal(events.length, 0);
			let thrown: unknown;
			try {
				finish();
			} catch (error) {
				thrown = error;
			}
			a.equal(thrown, failure);
			if (order !== 'outer first') {
				a.equal(events.length, 0);
				source.complete();
			}
			if (order === 'reentrant switch') {
				a.equal(events.length, 0);
				latest.next(2);
				latest.complete();
			}
			a.equal(events.at(-1), 'complete');
			finish();
			result.unsubscribe();
			a.equal(cleanups, 1);
			a.equalValues(
				events,
				order === 'reentrant switch' ? [2, 'complete'] : ['complete'],
			);
		});
	}

	for (const failing of ['downstream', 'both']) {
		it.should(`preserve the first failure on completion: ${failing}`, a => {
			const source = subject<number>();
			const innerError = new Error('inner');
			const downstreamError = new Error('downstream');
			const events: string[] = [];
			let finish!: () => void;
			const inner = observable(subscriber => {
				finish = subscriber.complete;
				subscriber.signal.subscribe(() => {
					events.push('inner');
					if (failing === 'both') throw innerError;
				});
			});
			source
				.switchMap(() => inner)
				.finalize(() => {
					events.push('finalize');
					throw downstreamError;
				})
				.subscribe({ complete: () => events.push('complete') });

			source.next(1);
			source.complete();
			let thrown: unknown;
			try {
				finish();
			} catch (error) {
				thrown = error;
			}
			a.equal(thrown, failing === 'both' ? innerError : downstreamError);
			finish();
			a.equalValues(events, ['inner', 'complete', 'finalize']);
		});
	}

	for (const failing of ['outer', 'inner', 'both']) {
		it.should(`release both subscriptions once when teardown fails: ${failing}`, a => {
			const outerError = new Error('outer');
			const innerError = new Error('inner');
			const stops: string[] = [];
			const source = observable<number>(subscriber => {
				subscriber.signal.subscribe(() => {
					stops.push('outer');
					if (failing !== 'inner') throw outerError;
				});
				subscriber.next(1);
			});
			const inner = observable(subscriber => {
				subscriber.signal.subscribe(() => {
					stops.push('inner');
					if (failing !== 'outer') throw innerError;
				});
			});

			const sub = source.switchMap(() => inner).subscribe();
			let thrown: unknown;
			try {
				sub.unsubscribe();
			} catch (error) {
				thrown = error;
			}
			a.equal(thrown, failing === 'inner' ? innerError : outerError);
			a.equalValues(stops, ['outer', 'inner']);
			sub.unsubscribe();
			a.equalValues(stops, ['outer', 'inner']);
		});
	}

	it.should('keep only the latest inner when the projection re-enters', a => {
		const source = subject<number>();
		const stale = subject<string>();
		const latest = subject<string>();
		const subscriptions: number[] = [];
		const events: string[] = [];

		source
			.switchMap(value => {
				if (value === 1) source.next(2);
				return defer(() => {
					subscriptions.push(value);
					return value === 1 ? stale : latest;
				});
			})
			.subscribe({
				next: value => events.push(value),
				complete: () => events.push('complete'),
			});

		source.next(1);
		a.equalValues(subscriptions, [2]);
		stale.next('stale');
		stale.complete();
		source.complete();
		latest.next('latest');
		latest.complete();
		a.equalValues(events, ['latest', 'complete']);
	});

	it.should('cancel the latest inner once after projection re-entry', a => {
		const source = subject<number>();
		const released: number[] = [];
		const subscription = source
			.switchMap(value => {
				if (value === 1) source.next(2);
				return observable(subscriber => {
					subscriber.signal.subscribe(() => released.push(value));
				});
			})
			.subscribe();

		source.next(1);
		a.equal(released.length, 0);
		subscription.unsubscribe();
		subscription.unsubscribe();
		a.equalValues(released, [2]);
	});

	it.should('ignore a promise rejected after projection re-entry', async a => {
		const source = subject<number>();
		const pending = Promise.withResolvers<string>();
		const events: unknown[] = [];
		source
			.switchMap(value => {
				if (value === 2) return Promise.resolve('latest');
				source.next(2);
				return pending.promise;
			})
			.subscribe({
				next: value => events.push(value),
				error: err => events.push(err),
				complete: () => events.push('complete'),
			});

		source.next(1);
		source.complete();
		pending.reject(new Error('stale'));
		await timer(0);
		a.equalValues(events, ['latest', 'complete']);
	});

	it.should('infer the resolved type of Promise projections', async a => {
		const format = (n: number) => Promise.resolve(n.toFixed());
		const source = of(42);
		const operator = switchMap(format);
		const piped = source.pipe(switchMap(format));
		const method = source.switchMap(format);

		a.equal(await (operator satisfies Operator<number, string>)(source), '42');
		a.equal(await (piped satisfies Observable<string>), '42');
		a.equal(await (method satisfies Observable<string>), '42');
	});

	it.should('check the source independently of the projected type', async a => {
		const format = (n: number) => of(n.toFixed());
		const mixed = (n: number) => (n > 0 ? of('yes') : Promise.resolve(false));
		const source = of(42);
		const formatted = source.pipe(switchMap(format)) satisfies Observable<string>;
		const result = source.pipe(switchMap(mixed)) satisfies Observable<string | boolean>;

		a.equal(await formatted, '42');
		a.equal(await result, 'yes');
		a.equal(await source.switchMap(format), '42');

		// @ts-expect-error String sources cannot feed number projections
		of('wrong').pipe(switchMap(format));
		// @ts-expect-error Mixed projections also require a number source
		of('wrong').pipe(switchMap(mixed));
	});

	it.should('ignore a superseded promise rejection', async a => {
		const source = subject<Promise<string>>();
		const pending = Promise.withResolvers<string>();
		const events: unknown[] = [];
		source.switchMap(value => value).subscribe({
			next: value => events.push(value),
			error: err => events.push(err),
			complete: () => events.push('complete'),
		});

		source.next(pending.promise);
		source.next(Promise.resolve('latest'));
		source.complete();
		pending.reject(new Error('stale'));

		await timer(0);
		a.equal(events.length, 2);
		a.equal(events[0], 'latest');
		a.equal(events[1], 'complete');
	});

	it.should('map-and-flatten each item to an Observable', a => {
		const e1 = cold('--1-----3--5-------|');
		const e1subs = '^                  !';
		const e2 = cold('x-x-x|              ', { x: '10' });
		const values = { x: '10', y: '30', z: '50' };
		const expected = replaceValues('--x-x-x-y-yz-z-z---|', values);
		const result = e1.switchMap(x => e2.map(i => +i * +x));

		expectLog(a, result, expected);
		a.equal(e1.subscriptions, e1subs);
	});
	it.should('handle outer throw', a => {
		const x = cold('--a--b--c--|');
		const e1 = cold('#');
		const { events } = logEvents(e1.switchMap(() => x));
		a.equal(events, '#');
	});

	it.should('handle outer empty', a => {
		const x = cold('--a--b--c--|');
		const e1 = cold('|');
		const result = logEvents(e1.switchMap(() => x));
		a.equal(result.events, '|');
	});

	it.should('raise error if project throws', a => {
		const e1 = cold('---x|');
		const result = e1.switchMap(() => {
			throw 'error';
		});
		const { events } = logEvents(result);
		a.equal(events, '---#');
	});

	it.should('unsub inner observables', a => {
		const unsubbed: string[] = [];

		of('a', 'b')
			.switchMap(x =>
				observable(subscriber => {
					subscriber.complete();
					subscriber.signal.subscribe(() => unsubbed.push(x));
				}),
			)
			.subscribe();

		a.equalValues(unsubbed, ['a', 'b']);
	});

	it.should(
		'stop listening to a synchronous observable when unsubscribed',
		a => {
			const sideEffects: number[] = [];
			const synchronousObservable = concat(
				defer(() => {
					sideEffects.push(1);
					return of(1);
				}),
				defer(() => {
					sideEffects.push(2);
					return of(2);
				}),
				defer(() => {
					sideEffects.push(3);
					return of(3);
				}),
			);

			of(null)
				.switchMap(() => synchronousObservable)
				.takeWhile(x => x !== 2)
				.subscribe();

			a.equalValues(sideEffects, [1, 2]);
		},
	);

	it.should('switch inner cold observables, inner never completes', a => {
		const x = cold('--a--b--c--d--e--|');
		const xsubs = '         ^         !';
		const y = cold('---f---g---h---i--');
		const ysubs = '                   ^';
		const e1 = cold('---------x---------y---------|');
		const e1subs = '^                            !';
		const expected = '-----------a--b--c----f---g---h---i--';
		const result = e1.switchMap(value => (value === 'x' ? x : y));

		expectLog(a, result, expected);
		a.equal(x.subscriptions, xsubs);
		a.equal(y.subscriptions, ysubs);
		a.equal(e1.subscriptions, e1subs);
	});

	it.should(
		'handle a synchronous switch to the second inner observable',
		a => {
			const x = cold('--a--b--c--d--e--|');
			const xsubs = '         (^!)';
			const y = cold('---f---g---h---i--|');
			const ysubs = '         ^                 !';
			const e1 = cold('---------(xy)----------------|');
			const e1subs = '^                         !';
			const expected = '------------f---g---h---i--|';

			const result = e1.switchMap(value => (value === 'x' ? x : y));

			expectLog(a, result, expected);
			a.equal(x.subscriptions, xsubs);
			a.equal(y.subscriptions, ysubs);
			a.equal(e1.subscriptions, e1subs);
		},
	);

	it.should('handle multiple subscriptions', a => {
		let emitted = 0;
		const done = a.async();
		const source = be(1);
		const o1 = source.debounceTime(0).switchMap(val => of(val));

		o1.subscribe(val => {
			a.equal(val, 1);
			if (++emitted === 3) done();
		});
		o1.subscribe(val => {
			a.equal(val, 1);
			if (++emitted === 3) done();
		});
		o1.subscribe(val => {
			a.equal(val, 1);
			if (++emitted === 3) done();
		});
	});

	/*it.should(
		'unsubscribe previous inner sub when getting synchronously reentrance during subscribing the inner sub',
		a => {
			const e = be(1);
			const results: Array<number> = [];

			e.take(3)
				.switchMap(value =>
					observable<number>(subscriber => {
						e.next(value + 1);
						subscriber.next(value);
					})
				)
				.subscribe(value => results.push(value));
			a.equalValues(results, [3]);
		}
	);*/
});

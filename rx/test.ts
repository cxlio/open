import {
	Observable,
	Reference,
	ReplaySubject,
	Signal,
	Subject,
	Subscriber,
	be,
	filter,
	first,
	map,
	observable,
	of,
	operators,
	pipe,
	ref,
	takeWhile,
	tap,
	timer,
	toPromise,
} from './index.js';
import combineLatestSuite from './test/combineLatest.js';
import catchErrorSuite from './test/catchError.js';
import concatSuite from './test/concat.js';
import concatMapSuite from './test/concatMap.js';
import debounceTimeSuite from './test/debounceTime.js';
import deferSuite from './test/defer.js';
import distinctUntilChangedSuite from './test/distinctUntilChanged.js';
import exhaustMapSuite from './test/exhaustMap.js';
import filterSuite from './test/filter.js';
import fromSuite from './test/from.js';
import mergeSuite from './test/merge.js';
import switchMapSuite from './test/switchMap.js';
import reduceSuite from './test/reduce.js';
import mergeMapSuite from './test/mergeMap.js';
import projectionSuite from './test/projection.js';
import takeSuite from './test/take.js';
import publishLast from './test/publishLast.js';
import finalizeSuite from './test/finalize.js';
import zipSuite from './test/zip.js';
import selectSuite from './test/select.js';
import shareSuite from './test/share.js';
import signalSuite from './test/signal.js';
import replayCapacitySuite from './test/replayCapacity.js';
import shareLatestSuite from './test/shareLatest.js';
import shareReplaySuite from './test/shareReplay.js';
import subjectSuite from './test/subject.js';
import orderedSubjectSuite from './test/orderedSubject.js';
import debounceFunctionSuite from './test/debounceFunction.js';
import intervalSuite from './test/interval.js';
import firstSuite from './test/first.js';
import throttleTimeSuite from './test/throttleTime.js';
import ignoreElementsSuite from './test/ignoreElements.js';

import { TestApi, spec } from '@cxl/spec';

declare function setInterval(fn: () => void, interval?: number): number;
declare function clearInterval(intervalId: number): void;
declare const setTimeout: (fn: () => unknown, n?: number) => number;

function empty() {
	return new Observable<void>(subs => subs.complete());
}

function throwError(msg: string) {
	return new Observable<void>(subs => subs.error(msg));
}

export default spec('rx', suite => {
	[
		catchErrorSuite,
		combineLatestSuite,
		concatSuite,
		concatMapSuite,
		deferSuite,
		debounceFunctionSuite,
		distinctUntilChangedSuite,
		filterSuite,
		finalizeSuite,
		firstSuite,
		fromSuite,
		exhaustMapSuite,
		mergeSuite,
		mergeMapSuite,
		projectionSuite,
		orderedSubjectSuite,
		intervalSuite,
		debounceTimeSuite,
		reduceSuite,
		ignoreElementsSuite,
		selectSuite,
		shareSuite,
		signalSuite,
		replayCapacitySuite,
		shareLatestSuite,
		shareReplaySuite,
		switchMapSuite,
		takeSuite,
		publishLast,
		zipSuite,
		subjectSuite,
		throttleTimeSuite,
		spec('projection cancellation', it => {
			for (const op of ['mergeMap', 'concatMap', 'exhaustMap'] as const) {
				it.should(`discard cancelled ${op} inputs`, async a => {
					for (const mode of ['immediate', 'delayed', 'lazy']) {
						const source = new Subject<number>();
						const pending = Promise.withResolvers<number>();
						const events: unknown[] = [];
						const sub = source[op](() => {
							sub.unsubscribe();
							if (mode === 'lazy')
								return observable<number>(() => {
									events.push('started');
								});
							return mode === 'immediate'
								? Promise.reject(new Error(mode))
								: pending.promise;
						}).subscribe({
							next: value => events.push(value),
							error: error => events.push(error),
							complete: () => events.push('complete'),
						});

						source.next(1);
						if (mode === 'delayed') {
							await timer(0);
							pending.reject(new Error(mode));
						}
						await timer(0);
						a.ok((sub as Subscriber<number>).closed);
						a.equal(events.length, 0);
					}
				});

				it.should(`forward live ${op} rejection once`, async a => {
					const failure = new Error('live');
					const errors: unknown[] = [];
					of(1)[op](() => Promise.reject(failure)).subscribe({
						error: error => errors.push(error),
					});
					await timer(0);
					a.equal(errors.length, 1);
					a.ok(errors[0] === failure);
				});
			}

			it.should('handle rejection during queued concatMap cancellation', async a => {
				const source = new Subject<number>();
				const first = new Subject<number>();
				const events: unknown[] = [];
				const sub = source.concatMap(value => {
					if (value === 1) return first;
					sub.unsubscribe();
					return Promise.reject(new Error('queued'));
				}).subscribe({
					next: value => events.push(value),
					error: error => events.push(error),
					complete: () => events.push('complete'),
				});
				source.next(1);
				source.next(2);
				first.complete();
				await timer(0);
				a.ok((sub as Subscriber<number>).closed);
				a.equal(events.length, 0);
			});
		}),
		spec('Observable', s => {
			const test = s.test.bind(s);

			test('constructor', a => {
				const observable = new Observable(function subscribe(observer) {
						observer.next(1);
						observer.next(2);
						observer.next(3);
						observer.complete();
					}),
					done = a.async();
				let i = 1;
				observable.subscribe({
					next(b) {
						a.equal(b, i++);
					},
					complete: done,
				});
			});

			test(
				'should accept an anonymous observer with just a next function and call the next function in the context' +
					' of the anonymous observer',
				a => {
					//intentionally not using lambda to avoid typescript's this context capture
					const o = {
						myValue: 'foo',
						next(x: number) {
							a.equal(this.myValue, 'foo');
							a.equal(x, 1);
						},
					};

					of(1).subscribe(o);
				},
			);
			test(
				'should accept an anonymous observer with just an error function and call the error function in the context' +
					' of the anonymous observer',
				a => {
					//intentionally not using lambda to avoid typescript's this context capture
					const o = {
						myValue: 'foo',
						error(err: unknown) {
							a.equal(this.myValue, 'foo');
							a.equal(err, 'bad');
						},
					};

					throwError('bad').subscribe(o);
				},
			);

			test(
				'should accept an anonymous observer with just a complete function and call the complete function in the' +
					' context of the anonymous observer',
				a => {
					//intentionally not using lambda to avoid typescript's this context capture
					const o = {
						myValue: 'foo',
						complete: function complete() {
							a.equal(this.myValue, 'foo');
						},
					};

					empty().subscribe(o);
				},
			);

			test('should send errors thrown in the constructor down the error path', (a: TestApi) => {
				new Observable<number>(() => {
					throw new Error('this should be handled');
				}).subscribe({
					error(err) {
						a.ok(err);
						a.assert(err instanceof Error);
						a.equal(err.message, 'this should be handled');
					},
				});
			});

			test('should be thenable', async a => {
				const res = await of(10);
				a.equal(res, 10);
			});

			test('should allow chaining operators', a => {
				const results: number[] = [];
				of(1, 2, 3)
					.pipe(
						map(x => x * 2),
						filter(x => x > 2),
						tap(x => results.push(x)),
					)
					.subscribe({
						complete() {
							a.equalValues(results, [4, 6]);
						},
					});
			});

			test('should handle errors with Partial Observers', a => {
				const o = {
					myValue: 'bar',
					next() {
						a.equal(this.myValue, 'bar');
					},
					error(err: unknown) {
						a.equal(this.myValue, 'bar');
						a.equal(err, 'error occurred');
					},
					complete() {
						a.equal(this.myValue, 'bar');
					},
				};

				const observable = new Observable(subscriber => {
					subscriber.error('error occurred');
				});

				observable.subscribe(o);
			});

			test('Cold Observable Behavior', a => {
				const time = a.mockSetTimeout();
				const coldObservable = new Observable<string>(observer => {
					observer.next('value1');
					observer.next('value2');
					setTimeout(() => {
						observer.next('value3');
						observer.complete();
					}, 100);
				});

				const results: string[] = [];
				coldObservable.subscribe({
					next(value) {
						results.push(value);
					},
					complete() {
						a.equalValues(results, ['value1', 'value2', 'value3']);
					},
				});
				time.advance(100);
			});
		}),

		spec('Observable#subscribe', s => {
			const test = s.test.bind(s);
			test('should be synchronous', a => {
				let subscribed = false;
				let nexted: string;
				let completed: boolean;
				const source = new Observable<string>(observer => {
					subscribed = true;
					observer.next('wee');
					a.equal(nexted, 'wee');
					observer.complete();
					a.ok(completed);
				});

				a.ok(!subscribed);

				let mutatedByNext = false;
				let mutatedByComplete = false;

				source.subscribe({
					next(x) {
						nexted = x;
						mutatedByNext = true;
					},
					complete() {
						completed = true;
						mutatedByComplete = true;
					},
				});

				a.ok(mutatedByNext);
				a.ok(mutatedByComplete);
			});

			test('should work when subscribe is called with no arguments', a => {
				const source = new Observable<string>(subscriber => {
					subscriber.next('foo');
					subscriber.complete();
					a.ok(subscriber);
				});

				source.subscribe();
			});

			test('should return a Subscription that calls the unsubscribe function returned by the subscriber', a => {
				let unsubscribeCalled = false;

				const source = new Observable<number>(({ signal }) => {
					signal.subscribe(() => (unsubscribeCalled = true));
				});

				const sub = source.subscribe(() => {
					//noop
				});
				a.equal(unsubscribeCalled, false);
				a.equal(typeof sub.unsubscribe, 'function');
				sub.unsubscribe();
				a.ok(unsubscribeCalled);
			});

			test('should ignore next messages after unsubscription', a => {
				const time = a.mockSetInterval();
				let times = 0;

				const subscription = new Observable<number>(observer => {
					let i = 0;
					const id = setInterval(() => observer.next(i++));
					observer.signal.subscribe(() => {
						clearInterval(id);
						a.equal(times, 2);
					});
				})
					.pipe(tap(() => (times += 1)))
					.subscribe(function () {
						if (times === 2) {
							subscription.unsubscribe();
						}
					});
				time.advance(2);
			});

			test('should ignore error messages after unsubscription', a => {
				const time = a.mockSetInterval();
				let times = 0;
				let errorCalled = false;

				const subscription = new Observable<number>(observer => {
					let i = 0;
					const id = setInterval(() => {
						observer.next(i++);
						if (i === 3) {
							observer.error(new Error());
						}
					});

					observer.signal.subscribe(() => {
						clearInterval(id);
						a.equal(times, 2);
						a.ok(!errorCalled);
					});
				})
					.pipe(tap(() => (times += 1)))
					.subscribe({
						next() {
							if (times === 2) {
								subscription.unsubscribe();
							}
						},
						error() {
							errorCalled = true;
						},
					});
				time.advance(2);
			});

			test('should ignore complete messages after unsubscription', a => {
				const time = a.mockSetInterval();
				let times = 0;
				let completeCalled = false;

				const subscription = new Observable<number>(observer => {
					let i = 0;
					const id = setInterval(() => {
						observer.next(i++);
						if (i === 3) {
							observer.complete();
						}
					});
					observer.signal.subscribe(() => {
						clearInterval(id);
						a.equal(times, 2);
						a.ok(!completeCalled);
					});
				})
					.pipe(tap(() => (times += 1)))
					.subscribe({
						next() {
							if (times === 2) {
								subscription.unsubscribe();
							}
						},
						complete() {
							completeCalled = true;
						},
					});
				time.advance(2);
			});

			test('should not be unsubscribed when other empty subscription completes', a => {
				let unsubscribeCalled = false;
				const source = new Observable<number>(({ signal }) => {
					signal.subscribe(() => {
						unsubscribeCalled = true;
					});
				});

				source.subscribe();
				a.ok(!unsubscribeCalled);
				empty().subscribe();
				a.ok(!unsubscribeCalled);
			});

			test('should not be unsubscribed when other subscription with same observer completes', a => {
				let unsubscribeCalled = false;
				const source = new Observable<number>(observer => {
					observer.signal.subscribe(() => {
						unsubscribeCalled = true;
					});
				});

				const observer = {};

				source.subscribe(observer);

				a.ok(!unsubscribeCalled);

				empty().subscribe(observer);

				a.ok(!unsubscribeCalled);
			});
		}),

		spec('Observable#pipe', s => {
			const test = s.test.bind(s);
			test('should pipe multiple operations', a => {
				let nextCalled = false;

				of('test')
					.pipe(
						map(x => x + x),
						map(x => x + '!!!'),
					)
					.subscribe({
						next(x) {
							nextCalled = true;
							a.equal(x, 'testtest!!!');
						},
						complete() {
							a.ok(nextCalled);
						},
					});
			});

			test('should forward errors', (a: TestApi) => {
				let errorCalled = false;

				of('test')
					.pipe(
						map(() => {
							throw new Error('hi');
						}),
						map(x => x + '!!!'),
					)
					.subscribe({
						error(e) {
							errorCalled = true;
							a.assert(e instanceof Error);
							a.equal(e.message, 'hi');
						},
						complete() {
							a.ok(errorCalled);
						},
					});
			});
		}),

		spec('Observable#unsubscribe()', s => {
			s.test('Observable#subscribe - unsubscribe', function (a) {
				const obs = new Observable(function (o) {
					o.next(0);
					o.next(0);
					o.complete();
				});
				let complete,
					times = 0;
				obs.subscribe({
					next: function () {
						times++;
					},
					complete: function () {
						complete = true;
					},
				});

				a.equal(times, 2);
				a.ok(complete);
			});
		}),

		spec('Observable - Error Propagation', s => {
			s.test('Unhandled Error', a => {
				try {
					throwError('error').subscribe();
				} catch (e) {
					a.equal(e, 'error');
				}
			});
		}),

		spec('toPromise', s => {
			s.test('rx#toPromise', async a => {
				const A = new Observable(s => {
					s.next('hello');
					s.complete();
				}),
					B = new Observable(s => s.error(true)),
					promise = toPromise(A);

				a.equal(await promise, 'hello');
				a.equal(await toPromise(B).catch((e: unknown) => e), true);
			});
		}),

		spec('Closed subject values', s => {
			for (const end of ['complete', 'error'] as const) {
				for (const type of ['BehaviorSubject', 'Reference']) {
					s.test(`${type} keeps its last value on ${end}`, a => {
						const subject = type === 'Reference' ? ref<number>() : be(0);
						const events: (number | string)[] = [];
						function terminate(event: string) {
							events.push(event);
							subject.next(2);
							a.equal(subject.value, 1);
						}
						subject.subscribe({
							next(value) {
								events.push(value);
								a.equal(subject.value, value);
							},
							complete: () => terminate('complete'),
							error: () => terminate('error'),
						});
						subject.next(1);
						if (end === 'complete') subject.complete();
						else subject.error('failure');
						subject.next(3);
						a.equal(subject.value, 1);
						a.equal(events.join(), type === 'Reference' ? `1,${end}` : `0,1,${end}`);
					});
				}

				s.test(`Empty Reference stays uninitialized on ${end}`, a => {
					const subject = ref<number>();
					function checkEmpty() {
						subject.next(1);
						a.equal(subject.hasValue, false);
						a.throws(() => subject.value);
					}
					subject.subscribe({ complete: checkEmpty, error: checkEmpty });
					if (end === 'complete') subject.complete();
					else subject.error('failure');
					checkEmpty();
				});
			}
		}),

		spec('BehaviorSubject', s => {
			s.test('BehaviorSubject#constructor', function (a) {
				let c = 1;
				const A = be(c);
				A.subscribe(val => a.equal(val, c));
				c++;
				A.next(c);
				a.equal(A.value, c);
			});
		}),

		spec('Reference', s => {
			s.test('Reference', a => {
				const ref = new Reference<boolean>();
				const done = a.async();

				a.ok(!ref.hasValue);
				ref.subscribe(val => a.equal(val, true));
				ref.next(true);
				a.ok(ref.hasValue);
				ref.subscribe(val => {
					a.ok(val);
					done();
				});
				ref.complete();
			});

			s.test('delivers updates made during initial replay', a => {
				const r = ref<number>();
				const values: number[] = [];
				r.next(1);
				const sub = r.subscribe(value => {
					values.push(value);
					if (value === 1) r.next(2);
				});
				a.equal(values.join(), '1,2');
				r.next(3);
				a.equal(values.join(), '1,2,3');
				sub.unsubscribe();
				r.next(4);
				a.equal(values.join(), '1,2,3');
			});

			s.test('take(1) completes during initial replay', a => {
				const r = ref<number>();
				const events: (number | string)[] = [];
				r.next(1);
				r.take(1).subscribe({
					next: value => events.push(value),
					complete: () => events.push('complete'),
				});
				a.equal(events.join(), '1,complete');
				r.next(2);
				a.equal(events.join(), '1,complete');
			});

			s.test('waits for a value and skips replay after completion', a => {
				const r = ref<number>();
				const events: (number | string)[] = [];
				const observer = {
					next: (value: number) => events.push(value),
					complete: () => events.push('complete'),
				};
				r.subscribe(observer);
				a.equal(events.length, 0);
				r.next(1);
				r.complete();
				r.subscribe(observer);
				a.equal(events.join(), '1,complete,complete');
			});

			s.test('should throw if not initialized', a => {
				const r = ref<boolean>();
				a.throws(() => r.value);
				r.next(true);
				a.equal(r.value, true);
			});
		}),

		spec('pipe', a => {
			a.test('support for multiple operators', a => {
				const v1 = be(1);
				const p1 = pipe(
					first(),
					filter<number>(v => !!v),
					tap(a => v1.next(a)),
				);
				of(2).pipe(p1).subscribe();
				a.equal(v1.value, 2);
			});
		}),

		spec('Subscriber', it => {
			it.should(
				'unsubscribe from synchronous parent after complete',
				a => {
					const done = a.async();
					of(1, 2, 3, 4)
						.takeWhile(val => val !== 3)
						.tap(val => {
							if (val === 4) throw new Error('should not fire 4');
						})
						.subscribe(val => {
							if (val > 1) {
								a.equal(val, 2);
								done();
							}
						});
				},
			);
			it.should('ignore next during takeWhile completion', a => {
				const source = new Subject<number>();
				const events: (number | string)[] = [];
				const sibling: number[] = [];
				source.subscribe(value => sibling.push(value));
				const stream = source.pipe(takeWhile(x => x > 0));
				const sub = stream.subscribe({
					next: value => events.push(value),
					complete() {
						events.push('complete');
						source.next(2);
						events.push('return');
					},
				}) as Subscriber<number>;
				sub.signal.subscribe(() => events.push('teardown'));

				source.next(1);
				source.next(0);
				a.ok(sub.closed);
				source.next(3);
				sub.unsubscribe();
				a.equalValues(events, [1, 'complete', 'return', 'teardown']);
				a.equalValues(sibling, [1, 0, 2, 3]);
			});
			for (const terminal of ['complete', 'error']) {
				it.should(`ignore next and ${terminal} during error handling`, a => {
					const source = new Subject<number>();
					const events: unknown[] = [];
					const sibling: number[] = [];
					source.subscribe(value => sibling.push(value));
					const stream = source.map(value => {
						if (value % 2) throw new Error('bad' + value);
						return value;
					});
					const sub = stream.subscribe({
						next: value => events.push(value),
						complete: () => events.push('complete'),
						error(error) {
							const { message } = error as Error;
							events.push(message);
							if (message !== 'bad1') return;
							source.next(2);
							if (terminal === 'complete') source.complete();
							else source.next(3);
							events.push('return');
						},
					}) as Subscriber<number>;
					sub.signal.subscribe(() => events.push('cleanup'));

					source.next(0);
					source.next(1);
					a.ok(sub.closed);
					source.next(4);
					sub.unsubscribe();
					a.equalValues(events, [0, 'bad1', 'return', 'cleanup']);
					a.equalValues(
						sibling,
						terminal === 'complete' ? [0, 1, 2] : [0, 1, 2, 3, 4],
					);
				});
			}
			it.should('clean up before propagating an error handler failure', a => {
				const failure = new Error('handler');
				const events: unknown[] = [];
				const sub = Subscriber({
					error() {
						throw failure;
					},
				});
				sub.signal.subscribe(() => events.push('cleanup'));
				try {
					sub.error(new Error('source'));
				} catch (error) {
					events.push(error);
				}
				a.ok(sub.closed);
				sub.unsubscribe();
				a.equal(events.length, 2);
				a.equal(events[0], 'cleanup');
				a.equal(events[1], failure);
			});
			it.should('ignore next messages after unsubscription', a => {
				let times = 0;

				const sub = Subscriber(
					{
						next() {
							times += 1;
						},
					},
					() => {},
				);

				sub.next(0);
				sub.next(0);
				sub.unsubscribe();
				sub.next(0);

				a.equal(times, 2);
			});

			it.should('ignore complete messages after unsubscription', a => {
				let times = 0;
				let completeCalled = false;

				const sub = Subscriber(
					{
						next() {
							times += 1;
						},
						complete() {
							completeCalled = true;
						},
					},
					() => {},
				);

				sub.next(0);
				sub.next(0);
				sub.unsubscribe();
				sub.next(0);
				sub.complete();

				a.equal(times, 2);
				a.ok(!completeCalled);
			});

			it.should(
				'not be closed when other subscriber with same observer instance completes',
				a => {
					const observer = {
						next() {
							/*noop*/
						},
					};

					const sub1 = Subscriber(observer, () => {});
					const sub2 = Subscriber(observer, () => {});

					sub2.complete();

					a.ok(!sub1.closed);
					a.ok(sub2.closed);
				},
			);

			it.should('call complete observer without any arguments', a => {
				let argument: unknown[] | undefined;

				const observer = {
					complete: (...args: unknown[]) => {
						argument = args;
					},
				};

				const sub1 = Subscriber(observer, () => {});
				sub1.complete();

				a.equal(argument?.length, 0);
			});

			it.should('NOT break this context on next methods', a => {
				// This is a contrived class to illustrate that we can pass another
				// object that is "observer shaped" and not have it lose its context
				// as it would have in v5 - v6.
				class CustomConsumer {
					valuesProcessed: string[] = [];

					// In here, we access instance state and alter it.
					next(value: string) {
						if (value === 'reset') {
							this.valuesProcessed = [];
						} else {
							this.valuesProcessed.push(value);
						}
					}
				}

				const consumer = new CustomConsumer();

				of('old', 'old', 'reset', 'new', 'new').subscribe(consumer);

				a.equalValues(consumer.valuesProcessed, ['new', 'new']);
			});
		}),

		spec('ReplaySubject', a => {
			a.should('replay rotated history before live values', a => {
				const subject = new ReplaySubject<number>(3);
				for (let i = 1; i <= 11; i++) subject.next(i);
				const values: number[] = [];
				subject.subscribe(value => values.push(value));
				subject.next(12);
				subject.next(13);
				a.equalValues(values, [9, 10, 11, 12, 13]);
			});

			for (const terminal of ['complete', 'error']) {
				a.should(`drain wrapped replay and pending writes before ${terminal}`, a => {
					const subject = new ReplaySubject<number>(4);
					for (let i = 1; i <= 13; i++) subject.next(i);
					const events: unknown[] = [];
					const failure = new Error('stored');
					const observer = {
						next(value: number) {
							events.push(value);
							if (value === 10) subject.next(14);
							if (value === 14) {
								subject.next(15);
								if (terminal === 'complete') subject.complete();
								else subject.error(failure);
							}
						},
						error: (err: unknown) => events.push(err),
						complete: () => events.push('complete'),
					};
					const end = terminal === 'complete' ? terminal : failure;
					subject.subscribe(observer);
					a.equalValues(events, [10, 11, 12, 13, 14, 15, end]);
					events.length = 0;
					subject.subscribe(observer);
					a.equalValues(events, [12, 13, 14, 15, end]);
					a.equal(events.at(-1), end);
				});
			}

			for (const size of [undefined, 0]) {
				a.should(`skip cached errors after cancellation with size ${size ?? 'default'}`, a => {
					const subject = new ReplaySubject<number>(size);
					const failure = new Error('stored');
					if (size === 0) subject.next(1);
					subject.error(failure);

					const signal = new Signal();
					signal.next();
					const events: unknown[] = [];
					const observer = {
						next: (value: number) => events.push(value),
						error: (err: unknown) => events.push(err),
						complete: () => events.push('complete'),
					};
					const cancelled = subject.subscribe({ ...observer, signal });
					a.equal(Reflect.get(cancelled, 'closed'), true);
					a.equal(events.length, 0);
					const active = subject.subscribe(observer);
					a.equal(Reflect.get(active, 'closed'), true);
					a.equal(events.length, 1);
					a.equal(events[0], failure);
				});
			}

			a.should('add the observer before running subscription code', a => {
				const subject = new ReplaySubject<number>();
				subject.next(1);
				const results: number[] = [];

				subject.subscribe(value => {
					results.push(value);
					if (value < 3) {
						subject.next(value + 1);
					}
				});

				a.equal(results[0], 1);
				a.equal(results[1], 2);
				a.equal(results[2], 3);
			});

			a.should('replay values upon subscription', a => {
				const done = a.async();
				const subject = new ReplaySubject<number>();
				const expects = [1, 2, 3];
				let i = 0;
				subject.next(1);
				subject.next(2);
				subject.next(3);
				subject.subscribe({
					next(x: number) {
						a.equal(x, expects[i++]);
						if (i === 3) {
							subject.complete();
						}
					},
					error() {
						throw new Error('should not be called');
					},
					complete() {
						done();
					},
				});
			});

			for (const size of [0, 1, Infinity]) {
				for (const end of ['complete', 'error']) {
					a.should(`ignore writes after ${end} with buffer size ${size}`, a => {
						const subject = new ReplaySubject<number>(size);
						const original = new Error('original');
						const terminal = end === 'error' ? original : 'complete';
						function listen() {
							const events: unknown[] = [];
							subject.subscribe({
								next: value => events.push(value),
								error: err => events.push(err),
								complete: () => events.push('complete'),
							});
							return events;
						}

						const active = listen();
						subject.next(1);
						subject.next(2);
						if (end === 'error') subject.error(original);
						else subject.complete();
						subject.next(3);
						subject.error(new Error('later'));
						subject.complete();

						function check(events: unknown[], values: number[]) {
							a.equal(events.length, values.length + 1);
							values.forEach((value, i) => a.equal(events[i], value));
							a.equal(events[values.length], terminal);
						}
						check(active, [1, 2]);
						const history = size === 0 ? [] : [1, 2].slice(-size);
						check(listen(), history);
						check(listen(), history);
					});
				}
			}

			a.should('replay values and complete', a => {
				const done = a.async();
				const subject = new ReplaySubject<number>();
				const expects = [1, 2, 3];
				let i = 0;
				subject.next(1);
				subject.next(2);
				subject.next(3);
				subject.complete();
				subject.subscribe({
					next: (x: number) => {
						a.equal(x, expects[i++]);
					},
					complete: done,
				});
			});

			a.should('replay values and error', a => {
				const done = a.async();
				const subject = new ReplaySubject<number>();
				const expects = [1, 2, 3];
				let i = 0;
				subject.next(1);
				subject.next(2);
				subject.next(3);
				subject.error('fooey');
				subject.subscribe({
					next: (x: number) => {
						a.equal(x, expects[i++]);
					},
					error: err => {
						a.equal(err, 'fooey');
						done();
					},
				});
			});

			a.should('only replay values within its buffer size', a => {
				const done = a.async();
				const subject = new ReplaySubject<number>(2);
				const expects = [2, 3];
				let i = 0;
				subject.next(1);
				subject.next(2);
				subject.next(3);
				subject.subscribe({
					next: (x: number) => {
						a.equal(x, expects[i++]);
						if (i === 2) {
							subject.complete();
						}
					},
					error: () => {
						throw new Error('should not be called');
					},
					complete() {
						done();
					},
				});
			});

			a.should(
				'Confirm late subscribers receive buffered but not emitted values',
				a => {
					const subject = new ReplaySubject<number>(2);
					const expectedBufferedValues = [2, 3, 2, 3, 4];
					const bufferedValues: number[] = [];
					const emittedValues: number[] = [];

					// Emit values before late subscription
					subject.next(1);
					subject.next(2);
					subject.next(3);

					// Late subscription observing buffered values
					subject.subscribe(value => bufferedValues.push(value));
					bufferedValues.forEach(value => subject.next(value));

					// Ensure new emitted values are received after late subscription
					subject.next(4);
					subject.subscribe(value => emittedValues.push(value));

					// Validate outcomes
					a.equalValues(bufferedValues, expectedBufferedValues);
					a.equalValues(emittedValues, [3, 4]);
				},
			);
		}),

		spec('operators', they => {
			they.should('be defined in the prototype of Observable', a => {
				for (const op in operators)
					a.ok(Observable.prototype[op as keyof typeof operators]);
			});

			they.should('unsubscribe from source on complete', a => {
				let wasCalled = 0;

				const source = observable(subs => {
					subs.complete();
					subs.signal.subscribe(() => wasCalled++);
				});
				const obs = source.switchMap(s => of(s));
				obs.subscribe();
				a.equal(wasCalled, 1);
			});
		}),
	].forEach(t => suite.addSpec(t));
});

import { expectLog } from './util.js';
import { concatMap, exhaustMap, first, mergeMap, from, fromAsync, fromIterable, fromPromise, type Observable, type Observer, type Subscribable, of, Signal, Subject, switchMap, take, timer } from '../index.js';
import { spec } from '@cxl/spec';

declare const process: {
	getBuiltinModule(name: 'node:vm'): { runInNewContext(code: string): unknown };
};

export default spec('from', s => {
	s.test('subscribes lazily and releases each synchronous subscription', a => {
		const events: string[] = [];
		let starts = 0;
		const source: Subscribable<number> = {
			subscribe(observer: Observer<number>) {
				const id = ++starts;
				events.push('start' + id);
				observer.next?.(42);
				observer.complete?.();
				return { unsubscribe: () => events.push('stop' + id) };
			},
		};
		const inferred = from(source);
		const stream: Observable<number> = inferred;
		a.equal(starts, 0);
		for (let i = 0; i < 2; i++)
			stream.subscribe({
				next: value => events.push(String(value)),
				complete: () => events.push('complete'),
			});
		a.equal(events.join(','), 'start1,42,complete,stop1,start2,42,complete,stop2');
	});

	const callables: (((value: number) => number) & Partial<Subscribable<number>>)[] = [
		() => 0, value => value,
	];
	for (const fn of callables) {
		s.test(`subscribes to a callable of arity ${fn.length} instead of indexing it`, a => {
			const events: string[] = [];
			const source = Object.assign(fn, {
				subscribe(observer: Observer<number>) {
					a.ok(this === source);
					events.push('start');
					observer.next?.(42);
					observer.complete?.();
					return { unsubscribe: () => events.push('stop') };
				},
			});
			const stream = from<number>(source);
			a.equal(events.length, 0);
			for (let i = 0; i < 2; i++)
				stream.subscribe({
					next: value => events.push(String(value)),
					complete: () => events.push('complete'),
				});
			a.equal(events.join(','), 'start,42,complete,stop,start,42,complete,stop');
		});
	}

	s.test('forwards a subscribable error and releases the handle', a => {
		const failure = new Error('failed');
		let stops = 0;
		const errors: unknown[] = [];
		from({
			subscribe(observer: Observer<number>) {
				observer.error?.(failure);
				return { unsubscribe: () => stops++ };
			},
		}).subscribe({
			error: error => errors.push(error),
			complete: () => a.ok(false),
		});
		a.equal(errors.length, 1);
		a.equal(errors[0], failure);
		a.equal(stops, 1);
	});

	s.test('cancels a subscribable once and ignores later values', a => {
		let sink: Observer<number> | undefined;
		let stops = 0;
		const values: number[] = [];
		const subscription = from<number>({
			subscribe(observer: Observer<number>) {
				sink = observer;
				return { unsubscribe: () => stops++ };
			},
		}).subscribe(value => values.push(value));
		sink?.next?.(1);
		subscription.unsubscribe();
		subscription.unsubscribe();
		sink?.next?.(2);
		a.equal(values.join(','), '1');
		a.equal(stops, 1);
	});

	s.test('reads a virtual subscribe method once and preserves its receiver', a => {
		let reads = 0;
		const source = new Proxy({
			subscribe(observer: Observer<number>) {
				a.equal(this, source);
				observer.next?.(6);
				observer.complete?.();
				return { unsubscribe: () => undefined };
			},
		}, {
			has: () => false,
			get(target, key): unknown {
				if (key === 'subscribe') reads++;
				return Reflect.get(target, key);
			},
		});
		const stream = from<number>(source);
		a.equal(reads, 0);
		expectLog(a, stream, '(6|)');
		a.equal(reads, 1);
	});

	s.test('reads a virtual iterator directly from a proxy', a => {
		const input = new Proxy({ length: 0 }, {
			get(target, key): unknown {
				return key === Symbol.iterator ? () => [5].values() : Reflect.get(target, key);
			},
		});
		expectLog(a, from<number>(input), '(5|)');
	});

	s.test('checks usable interfaces lazily on each subscription', a => {
		let reads = 0;
		const source = {
			length: undefined,
			get [Symbol.iterator]() {
				return reads++ ? () => [7].values() : undefined;
			},
			subscribe(observer: Observer<number>) {
				observer.next?.(4);
				observer.complete?.();
				return { unsubscribe: () => undefined };
			},
		};
		const stream = from<number>(source);
		a.equal(reads, 0);
		expectLog(a, stream, '(4|)');
		expectLog(a, stream, '(7|)');
		a.equal(reads, 2);
	});

	s.test('prefers iteration over an external subscribe method', a => {
		const source = {
			*[Symbol.iterator]() {
				yield 1;
				yield 2;
			},
			subscribe() {
				throw new Error('unexpected subscription');
			},
		};
		expectLog(a, from<number>(source), '(12|)');
	});

	s.test('prefers array-like values over an external subscribe method', a => {
		const source = {
			0: 7,
			length: 1,
			subscribe() {
				throw new Error('unexpected subscription');
			},
		};
		expectLog(a, from<number>(source), '(7|)');
	});

	const ForeignPromise = process
		.getBuiltinModule('node:vm')
		.runInNewContext('Promise') as PromiseConstructor;

	function proxyPromise(value: number | Error) {
		return new Proxy(value instanceof Error ? Promise.reject<number>(value) : Promise.resolve(value), {
			get(target, key): unknown {
				if (key === 'then' || key === 'catch' || key === 'finally')
					return target[key].bind(target);
				return Reflect.get(target, key);
			},
		});
	}

	function foreignPromise(value: number | Error) {
		return value instanceof Error ? ForeignPromise.reject<number>(value) : ForeignPromise.resolve(value);
	}

	for (const [kind, promise] of [
		['promises with overridden catch', (value: number | Error, onCatch?: () => void) => {
			const input = value instanceof Error ? Promise.reject<number>(value) : Promise.resolve(value);
			input.catch = () => {
				onCatch?.();
				throw new Error('unexpected catch call');
			};
			return input;
		}],
		['foreign promises', foreignPromise],
		['same-realm Promise proxies', proxyPromise],
	] as const) {
		for (const [name, create] of [
			['from', from],
			['fromPromise', fromPromise],
			['fromAsync', (input: Promise<number>) => fromAsync(() => input)],
			['switchMap', (input: Promise<number>) => of(1).pipe(switchMap(() => input))],
		] as const) {
			s.test(`${name} handles ${kind}`, async a => {
				const reason = new Error(kind);
				for (const reject of [false, true]) {
					let catchCalls = 0;
					const input = promise(reject ? reason : 42, () => catchCalls++);
					const events: unknown[] = [];
					const stream = create(input);
					if (name === 'from' || name === 'fromPromise') await timer(0);
					stream.subscribe({
						next: value => events.push('next', value),
						error: error => events.push('error', error),
						complete: () => events.push('complete'),
					});
					await timer(0);
					a.equal(catchCalls, 0);
					a.equal(events.length, reject ? 2 : 3);
					a.equal(events[0], reject ? 'error' : 'next');
					a.ok(events[1] === (reject ? reason : 42));
					if (!reject) a.equal(events[2], 'complete');
				}
			});
		}

		for (const project of [switchMap, mergeMap, concatMap, exhaustMap]) {
			s.test(`${project.name} discards rejected ${kind} after cancellation`, async a => {
				const source = new Subject<number>();
				const events: unknown[] = [];
				const sub = source.pipe(project(() => {
					sub.unsubscribe();
					return promise(new Error('discarded'));
				})).subscribe({
					next: value => events.push(value),
					error: error => events.push(error),
					complete: () => events.push('complete'),
				});
				source.next(1);
				await timer(0);
				a.equal(events.length, 0);
			});
		}
	}

	s.test('keeps Promise-tagged iterables lazy when converted or discarded', a => {
		const calls: string[] = [];
		const input = {
			[Symbol.iterator]: () => ['a', 'b'].values(),
			[Symbol.toStringTag]: 'Promise',
			then: () => calls.push('then'),
			catch: () => calls.push('catch'),
		};
		const values: string[] = [];
		from(input).subscribe(value => values.push(value));
		a.equalValues(values, ['a', 'b']);

		const source = new Subject<number>();
		const sub = source.mergeMap(() => {
			sub.unsubscribe();
			return input;
		}).subscribe();
		source.next(1);
		a.equal(calls.length, 0);
	});

	s.test('should create an observable from an array', a => {
		let current = 10,
			count = 0;
		const done = a.async();

		from([10, 20, 30]).subscribe({
			next(val) {
				a.equal(val, current);
				current += 10;
				count++;
			},
			complete() {
				a.equal(count, 3);
				done();
			},
		});
	});
	s.test('uses the initial length for the first array-like value', a => {
		let reads = 0;
		const source = from({
			0: 8,
			get length() {
				return ++reads === 1 ? 1 : 0;
			},
		});
		expectLog(a, source, '(8|)');
		a.equal(reads, 2);
		reads = 0;
		expectLog(a, source.pipe(take(1)), '(8|)');
		a.equal(reads, 1);
	});

	s.test('reads array-like values afresh on each subscription', a => {
		let reads = 0;
		const input: ArrayLike<string> = {
			length: 2,
			get 0() {
				reads++;
				return 'a';
			},
			1: 'b',
		};
		const source: Observable<string> = from(input);
		a.equal(reads, 0);
		expectLog(a, source, '(ab|)');
		expectLog(a, source, '(ab|)');
		a.equal(reads, 2);
	});

	s.test('completes an empty array-like input', a => {
		expectLog(a, from({ length: 0 }), '|');
	});

	s.test('stops reading array-like indices after take(1)', a => {
		let reads = 0;
		const input = {
			length: 2,
			0: 'a',
			get 1() {
				reads++;
				return 'b';
			},
		};
		expectLog(a, from(input).pipe(take(1)), '(a|)');
		a.equal(reads, 0);
	});

	s.test('checks for an iterator on each subscription', a => {
		let reads = 0;
		const input = {
			length: 1,
			0: 'a',
			get [Symbol.iterator]() {
				return reads++ ? () => ['b'].values() : undefined;
			},
		};
		const source = from(input);
		a.equal(reads, 0);
		expectLog(a, source, '(a|)');
		expectLog(a, source, '(b|)');
		a.equal(reads, 2);
	});

	s.test('prefers iteration over indexed values', a => {
		const input = {
			length: 1,
			0: 'a',
			*[Symbol.iterator]() {
				yield 'b';
			},
		};
		expectLog(a, from(input), '(b|)');
	});

	s.test('should create an observable from a promise', a => {
		const done = a.async();
		let count = 0;

		from(new Promise(resolve => resolve(10))).subscribe({
			next(val) {
				a.equal(val, 10);
				count++;
			},
			complete() {
				a.equal(count, 1);
				done();
			},
		});
	});
	s.test('ignores a promise rejection after unsubscribe', async a => {
		const pending = Promise.withResolvers<number>();
		const events: unknown[] = [];
		const subscription = from(pending.promise).subscribe({
			next: value => events.push(value),
			error: err => events.push(err),
			complete: () => events.push('complete'),
		});

		subscription.unsubscribe();
		pending.reject(new Error('cancelled'));
		await timer(0);
		a.equal(events.length, 0);
	});

	for (const create of [from, fromPromise]) {
		for (const timing of ['immediate', 'delayed']) {
			s.test(`${create.name} handles ${timing} rejection after pre-cancellation`, async a => {
				const signal = new Signal();
				signal.next();
				const reason = new Error('failure');
				const pending = Promise.withResolvers<number>();
				if (timing === 'immediate') pending.reject(reason);
				const source = create(pending.promise);
				const events: unknown[] = [];
				source.subscribe({
					signal,
					next: value => events.push(value),
					error: err => events.push(err),
					complete: () => events.push('complete'),
				});
				if (timing === 'delayed') {
					await timer(0);
					pending.reject(reason);
				}
				await timer(0);
				a.equal(events.length, 0);

				const errors: unknown[] = [];
				source.subscribe({ error: err => errors.push(err) });
				await timer(0);
				a.equal(errors.length, 1);
				a.equal(errors[0], reason);
				a.equal(events.length, 0);
			});
		}
	}

	s.test('forwards an active promise rejection exactly once', async a => {
		const reason = new Error('failure');
		const errors: unknown[] = [];
		from(Promise.reject(reason)).subscribe({
			next: () => a.ok(false),
			error: err => errors.push(err),
			complete: () => a.ok(false),
		});

		await timer(0);
		a.equal(errors.length, 1);
		a.equal(errors[0], reason);
	});

	function* numbers() {
		yield 1;
		yield 2;
		yield 3;
	}

	s.test('should exhaust a finite generator', a => {
		expectLog(a, from(numbers()), '(123|)');
	});

	for (const create of [from, fromIterable]) {
		for (const [name, operator, limit, expected] of [
			['first', first<number>(), 1, '(1|)'],
			['take(2)', take<number>(2), 2, '(12|)'],
		] as const) {
			s.test(`${create.name} should close the generator on ${name}`, a => {
				const iterator = numbers();
				let pulls = 0,
					returns = 0;
				const next = iterator.next.bind(iterator);
				const close = iterator.return.bind(iterator);
				iterator.next = () => {
					pulls++;
					return next();
				};
				iterator.return = value => {
					returns++;
					return close(value);
				};

				expectLog(a, create(iterator).pipe(operator), expected);
				a.equal(pulls, limit);
				a.equal(returns, 1);
			});
		}
	}

	s.test('should report an active generator error once', a => {
		const failure = new Error('iterator failed');
		function* generate() {
			yield 1;
			throw failure;
		}
		let events = '';
		fromIterable(generate()).subscribe({
			next: value => (events += value),
			error: err => {
				a.equal(err, failure);
				events += '#';
			},
			complete: () => (events += '|'),
		});
		a.equal(events, '1#');
	});

	s.test('should create an observable from a `async function()`', a => {
		const done = a.async();
		async function generateValue() {
			return 10;
		}
		fromAsync(generateValue).subscribe({
			next(val) {
				a.equal(val, 10);
			},
			complete() {
				done();
			},
		});
	});

	s.test('should create an observable from observable', a => {
		const done = a.async();
		const source = of(10);
		a.equal(from(source), source);
		let count = 0;

		from(source).subscribe({
			next(val) {
				a.equal(val, 10);
				count++;
			},
			complete() {
				a.equal(count, 1);
				done();
			},
		});
	});
});

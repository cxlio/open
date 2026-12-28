import { expectLog } from './util.js';
import { first, from, fromAsync, fromIterable, fromPromise, type Observable, of, Signal, Subject, switchMap, take, timer } from '../index.js';
import { spec } from '@cxl/spec';

declare const process: {
	getBuiltinModule(name: 'node:vm'): { runInNewContext(code: string): unknown };
};

export default spec('from', s => {
	const ForeignPromise = process
		.getBuiltinModule('node:vm')
		.runInNewContext('Promise') as PromiseConstructor;

	for (const name of ['from', 'switchMap']) {
		s.test(`${name} handles promises from another realm`, async a => {
			const reason = new Error('foreign');
			for (const reject of [false, true]) {
				const input = reject
					? ForeignPromise.reject<number>(reason)
					: ForeignPromise.resolve(42);
				const events: unknown[] = [];
				const stream = name === 'from'
					? from(input)
					: of(1).pipe(switchMap(() => input));
				stream.subscribe({
					next: value => events.push('next', value),
					error: error => events.push('error', error),
					complete: () => events.push('complete'),
				});
				await timer(0);
				a.equal(events.length, reject ? 2 : 3);
				a.equal(events[0], reject ? 'error' : 'next');
				a.ok(events[1] === (reject ? reason : 42));
				if (!reject) a.equal(events[2], 'complete');
			}
		});
	}

	s.test('handles a discarded foreign rejection after cancellation', async a => {
		const source = new Subject<number>();
		const events: unknown[] = [];
		const sub = source.pipe(switchMap(() => {
			sub.unsubscribe();
			return ForeignPromise.reject(new Error('discarded'));
		})).subscribe({
			next: value => events.push(value),
			error: error => events.push(error),
			complete: () => events.push('complete'),
		});
		source.next(1);
		await timer(0);
		a.equal(events.length, 0);
	});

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

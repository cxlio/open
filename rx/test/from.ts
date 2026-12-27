import { expectLog } from './util.js';
import { first, from, fromAsync, fromIterable, fromPromise, of, Signal, take, timer } from '../index.js';
import { spec } from '@cxl/spec';

export default spec('from', s => {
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

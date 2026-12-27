import { OrderedSubject } from '../index.js';
import { spec } from '@cxl/spec';

export default spec('OrderedSubject', s => {
	s.test('OrderedSubject#constructor', function (a) {
		const orderedSubject = new OrderedSubject<number>();
		a.ok(orderedSubject instanceof OrderedSubject);
	});

	for (const terminal of ['complete', 'error'] as const) {
		s.test(`OrderedSubject drains values before nested ${terminal}`, a => {
			const subject = new OrderedSubject<number>();
			const error = new Error('original');
			const first: unknown[] = [];
			const second: unknown[] = [];
			const removed: unknown[] = [];

			for (const events of [first, second, removed]) {
				const subscription = subject.subscribe({
					next(value) {
						events.push(value);
						if (events === removed) subscription.unsubscribe();
						if (events === first && value === 1) {
							subject.next(2);
							if (terminal === 'complete') subject.complete();
							else subject.error(error);
							subject.next(3);
							subject.error(new Error('ignored'));
							subject.complete();
						}
					},
					complete: () => events.push('complete'),
					error: e => events.push(e),
				});
			}

			subject.next(1);
			for (const events of [first, second]) {
				a.equalValues(events.slice(0, 2), [1, 2]);
				a.equal(events.length, 3);
				a.equal(events[2], terminal === 'complete' ? 'complete' : error);
			}
			a.equalValues(removed, [1]);
			a.ok(subject.closed);
		});
	}

	s.test('OrderedSubject completes before rethrowing a listener failure', a => {
		const subject = new OrderedSubject<number>();
		const failure = new Error('listener');
		const events: (number | string)[] = [];
		subject.subscribe(() => {
			subject.next(2);
			subject.complete();
			throw failure;
		});
		subject.subscribe({
			next: value => events.push(value),
			complete: () => events.push('complete'),
		});

		let caught;
		try {
			subject.next(1);
		} catch (e) {
			caught = e;
		}
		a.equal(caught, failure);
		a.equalValues(events, [1, 2, 'complete']);
	});

	for (const nested of [true, false]) {
		s.test(`${nested ? 'Nested: first' : 'Idle: last'} error handler failure wins`, a => {
			const subject = new OrderedSubject<number>();
			const first = new Error('first');
			const last = new Error('last');
			const calls: Error[] = [];
			subject.subscribe({
				next: () => subject.error('source'),
				error: () => undefined,
			});
			for (const failure of [first, last])
				subject.subscribe({
					error() {
						calls.push(failure);
						throw failure;
					},
				});

			let caught;
			try {
				if (nested) subject.next(1);
				else subject.error('source');
			} catch (e) {
				caught = e;
			}
			a.equal(caught, nested ? first : last);
			a.equalValues(calls, [first, last]);
		});
	}

	s.test('OrderedSubject finishes delivery before rethrowing', a => {
		const subject = new OrderedSubject<number>();
		const values: number[] = [];
		const error = new Error('first');
		let calls = 0;
		subject.subscribe(() => {
			calls++;
			subject.next(2);
			throw error;
		});
		subject.subscribe(value => values.push(value));

		let caught;
		try {
			subject.next(1);
		} catch (e) {
			caught = e;
		}

		a.equal(caught, error);
		a.equalValues(values, [1, 2]);
		subject.next(3);
		a.equal(calls, 1);
		a.equalValues(values, [1, 2, 3]);
	});

	s.test('OrderedSubject emits values in order', function (a) {
		const orderedSubject = new OrderedSubject<number>();
		const results: number[] = [];

		orderedSubject.subscribe(value => results.push(value));
		orderedSubject.next(1);
		orderedSubject.next(2);
		orderedSubject.next(3);

		a.equalValues(results, [1, 2, 3]);
	});

	s.test('OrderedSubject recovers after a listener throws', a => {
		const subject = new OrderedSubject<number>();
		const values: number[] = [];
		const error = new Error('bad');
		subject.subscribe(value => values.push(value));
		let calls = 0;
		subject.subscribe(() => {
			calls++;
			throw error;
		});

		let caught;
		try {
			subject.next(1);
		} catch (e) {
			caught = e;
		}

		a.equal(caught, error);
		subject.next(2);
		subject.next(3);
		a.equal(calls, 1);
		a.equalValues(values, [1, 2, 3]);
	});

	s.test('OrderedSubject drains queued values before rethrowing', a => {
		const subject = new OrderedSubject<number>();
		const values: number[] = [];
		const error = new Error('queued');
		subject.subscribe(value => {
			values.push(value);
			if (value === 1) {
				subject.next(2);
				subject.next(3);
				subject.next(4);
			}
		});
		subject.subscribe(value => {
			if (value === 2) throw error;
		});

		let caught;
		try {
			subject.next(1);
		} catch (e) {
			caught = e;
		}

		a.equal(caught, error);
		a.equalValues(values, [1, 2, 3, 4]);
		subject.next(5);
		a.equalValues(values, [1, 2, 3, 4, 5]);
	});

	s.test('OrderedSubject handles nested emissions', function (a) {
		const orderedSubject = new OrderedSubject<number>();
		const results: number[] = [];

		orderedSubject.subscribe(value => {
			results.push(value);
			if (value === 2) {
				// Emit additional value during processing
				orderedSubject.next(4);
			}
		});
		orderedSubject.next(1);
		orderedSubject.next(2);
		orderedSubject.next(3);

		a.equalValues(results, [1, 2, 4, 3]);
	});

	s.test('OrderedSubject with multiple subscribers', function (a) {
		const orderedSubject = new OrderedSubject<number>();
		const results1: number[] = [];
		const results2: number[] = [];

		orderedSubject.subscribe(value => results1.push(value));
		orderedSubject.subscribe(value => results2.push(value));
		orderedSubject.next(1);
		orderedSubject.next(2);
		orderedSubject.next(3);

		a.equalValues(results1, [1, 2, 3]);
		a.equalValues(results2, [1, 2, 3]);
	});

	s.test(
		'OrderedSubject handles queue when subscriber unsubscribes',
		function (a) {
			const orderedSubject = new OrderedSubject<number>();
			const results: number[] = [];

			const subscription = orderedSubject.subscribe(value => {
				results.push(value);
				if (value === 2) {
					subscription.unsubscribe();
				}
			});
			orderedSubject.next(1);
			orderedSubject.next(2);
			orderedSubject.next(3);
			orderedSubject.next(4);

			a.equalValues(results, [1, 2]);
		},
	);

	s.test('OrderedSubject processes queued values after completion', a => {
		const orderedSubject = new OrderedSubject<number>();
		const results: number[] = [];
		const done = a.async();

		orderedSubject.subscribe({
			next(value) {
				results.push(value);
			},
			complete() {
				a.equalValues(results, [1, 2]);
				done();
			},
		});
		orderedSubject.next(1);
		orderedSubject.next(2);
		orderedSubject.complete();
		orderedSubject.next(3); // Should be ignored after complete
	});
});

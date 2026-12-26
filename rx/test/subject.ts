import {
	combineLatest,
	finalize,
	merge,
	ReplaySubject,
	Subject,
	subject,
	Subscriber,
	zip,
} from '../index.js';
import { spec } from '@cxl/spec';

export default spec('Subject', s => {
	s.test('Subject#constructor', function (a) {
		const s = subject();
		let c = 1;
		s.subscribe(function (b) {
			a.equal(b, c);
		});
		s.subscribe(function (b) {
			a.equal(b, c);
		});

		s.next(c);
		c++;
		s.next(c);
	});

	class DebugSubject extends Subject<unknown> {
		observers = new Set<Subscriber<unknown>>();
	}

	for (const combine of [merge, zip, combineLatest])
		s.test(`${combine.name} handles a shared source error once`, a => {
			const source = new DebugSubject();
			const failure = new Error('source');
			const errors: unknown[] = [];
			const sub = combine(source, source).subscribe({
				error: e => errors.push(e),
			});

			source.error(failure);

			a.equal(errors.length, 1);
			a.equal(errors[0], failure);
			a.ok((sub as Subscriber<unknown>).closed);
			a.equal(source.observers.size, 0);
		});

	for (const Source of [Subject, ReplaySubject])
		s.test(`${Source.name} skips a sibling removed during error delivery`, a => {
			const source = new Source<number>();
			const failure = new Error('source');
			const calls: string[] = [];
			source.subscribe({
				error: e => {
					a.equal(e, failure);
					calls.push('A');
					removed.unsubscribe();
				},
			});
			const removed = source.subscribe({ error: () => calls.push('B') });
			source.subscribe({
				error: e => {
					a.equal(e, failure);
					calls.push('C');
				},
			});

			source.error(failure);
			source.error(new Error('again'));
			source.complete();
			a.equalValues(calls, ['A', 'C']);
		});

	s.test('Subject finishes delivery before rethrowing', a => {
		const subject = new Subject<number>();
		const values: number[] = [];
		const error = new Error('first');
		let calls = 0;
		subject.subscribe(() => {
			calls++;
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
		a.equalValues(values, [1]);
		subject.next(3);
		a.equal(calls, 1);
		a.equalValues(values, [1, 3]);
	});

	s.test('next preserves the first failure and the active snapshot', a => {
		const subject = new Subject<number>();
		const values: number[] = [];
		const late: number[] = [];
		subject.subscribe(() => {
			removed.unsubscribe();
			subject.subscribe(value => late.push(value));
			throw undefined;
		});
		const removed = subject.subscribe(value => values.push(-value));
		let secondCalls = 0;
		subject.subscribe(() => {
			secondCalls++;
			throw new Error('second');
		});
		subject.subscribe(value => values.push(value));

		let caught: unknown = 'no failure';
		try {
			subject.next(1);
		} catch (e) {
			caught = e;
		}

		a.equal(caught, undefined);
		a.equal(secondCalls, 1);
		a.equalValues(values, [1]);
		a.equalValues(late, []);
		subject.next(2);
		a.equalValues(late, [2]);
	});

	s.test('error', function (a) {
		const subject = new Subject();
		let c = 1;
		subject.subscribe({
			next(b) {
				a.equal(b, c);
			},
			error() {
				/* noop */
			},
		});
		subject.subscribe({ error: b => a.equal(b, c) });

		subject.next(c);
		c++;
		subject.error(c);
	});

	s.test('complete', a => {
		const subject = new Subject(),
			done = a.async();
		let c = 1;
		subject.subscribe(b => a.equal(b, c));
		subject.subscribe(b => a.equal(b, c));
		subject.subscribe({ complete: done });

		subject.next(c);
		c++;
		subject.complete();
		subject.complete();
		// It should ignore following next
		subject.subscribe(b => a.equal(b, c));
		subject.next(c);
	});

	for (const source of ['complete', 'finalize'])
		s.test(`finishes all listeners when ${source} throws`, a => {
			const subject = new Subject<number>();
			const events: string[] = [];
			const failure = new Error('first');
			const fail = () => {
				throw failure;
			};
			const first =
				source === 'complete'
					? subject.subscribe({ complete: fail })
					: subject.pipe(finalize(fail)).subscribe();
			const second = subject.subscribe({
				complete() {
					throw new Error('second');
				},
			});
			const last = subject
				.pipe(finalize(() => events.push('cleanup')))
				.subscribe({
					next: () => events.push('next'),
					complete: () => events.push('complete'),
				});

			let caught: unknown;
			try {
				subject.complete();
			} catch (error) {
				caught = error;
			}
			a.equal(caught, failure);
			a.equalValues(events, ['complete', 'cleanup']);
			a.ok(subject.closed);
			for (const sub of [first, second, last])
				a.ok((sub as Subscriber<number>).closed);

			subject.complete();
			subject.next(1);
			subject.subscribe({ complete: () => events.push('late') });
			a.equalValues(events, ['complete', 'cleanup', 'late']);
		});

	s.test('subscribe', it => {
		it.should('clean out unsubscribed subscribers', a => {
			const subject = new DebugSubject();
			const sub1 = subject.subscribe();
			const sub2 = subject.subscribe();

			a.equal(subject.observers.size, 2);
			sub1.unsubscribe();
			a.equal(subject.observers.size, 1);
			sub2.unsubscribe();
			a.equal(subject.observers.size, 0);
		});

		it.should(
			'unsubscribe when subscriber unsubscribes synchronously',
			a => {
				const subject = new Subject();
				const obs = subject
					.tap(val => a.ok(val !== 3))
					.take(2)
					.tap(val => a.ok(val !== 3));
				obs.subscribe();
				subject.next(1);
				subject.next(2);
				subject.next(3);
				subject.next(4);
				subject.next(5);
			},
		);

		it.should(
			'handle subscribers that arrive and leave at different times, ' +
				'subject does not complete',
			a => {
				const subject = new Subject<number>();
				const results1: (number | string)[] = [];
				const results2: (number | string)[] = [];
				const results3: (number | string)[] = [];

				subject.next(1);
				subject.next(2);
				subject.next(3);
				subject.next(4);

				const subscription1 = subject.subscribe({
					next(x) {
						results1.push(x);
					},
					error() {
						results1.push('E');
					},
					complete() {
						results1.push('C');
					},
				});

				subject.next(5);

				const subscription2 = subject.subscribe({
					next(x) {
						results2.push(x);
					},
					error() {
						results2.push('E');
					},
					complete() {
						results2.push('C');
					},
				});

				subject.next(6);
				subject.next(7);

				subscription1.unsubscribe();

				subject.next(8);

				subscription2.unsubscribe();

				subject.next(9);
				subject.next(10);

				const subscription3 = subject.subscribe({
					next(x) {
						results3.push(x);
					},
					error() {
						results3.push('E');
					},
					complete() {
						results3.push('C');
					},
				});

				subject.next(11);

				subscription3.unsubscribe();

				a.equalValues(results1, [5, 6, 7]);
				a.equalValues(results2, [6, 7, 8]);
				a.equalValues(results3, [11]);
			},
		);

		it.should(
			'handle subscribers that arrive and leave at different times, ' +
				'subject completes',
			a => {
				const subject = new Subject<number>();
				const results1: (number | string)[] = [];
				const results2: (number | string)[] = [];
				const results3: (number | string)[] = [];

				subject.next(1);
				subject.next(2);
				subject.next(3);
				subject.next(4);

				const subscription1 = subject.subscribe({
					next(x) {
						results1.push(x);
					},
					error() {
						results1.push('E');
					},
					complete() {
						results1.push('C');
					},
				});

				subject.next(5);

				const subscription2 = subject.subscribe({
					next: x => results2.push(x),
					error: () => results2.push('E'),
					complete: () => results2.push('C'),
				});

				subject.next(6);
				subject.next(7);

				subscription1.unsubscribe();

				subject.complete();

				subscription2.unsubscribe();

				const subscription3 = subject.subscribe({
					next: x => results3.push(x),
					error: () => results3.push('E'),
					complete: () => results3.push('C'),
				});

				subscription3.unsubscribe();

				a.equalValues(results1, [5, 6, 7]);
				a.equalValues(results2, [6, 7, 'C']);
				a.equalValues(results3, ['C']);
			},
		);
		it.should(
			'handle subscribers that arrive and leave at different times, ' +
				'subject completes before nexting any value',
			a => {
				const subject = new Subject<number>();
				const results1: (number | string)[] = [];
				const results2: (number | string)[] = [];
				const results3: (number | string)[] = [];

				const subscription1 = subject.subscribe({
					next(x) {
						results1.push(x);
					},
					error() {
						results1.push('E');
					},
					complete() {
						results1.push('C');
					},
				});

				const subscription2 = subject.subscribe({
					next(x) {
						results2.push(x);
					},
					error() {
						results2.push('E');
					},
					complete() {
						results2.push('C');
					},
				});

				subscription1.unsubscribe();

				subject.complete();

				subscription2.unsubscribe();

				const subscription3 = subject.subscribe({
					next(x) {
						results3.push(x);
					},
					error() {
						results3.push('E');
					},
					complete() {
						results3.push('C');
					},
				});

				subscription3.unsubscribe();

				a.equalValues(results1, []);
				a.equalValues(results2, ['C']);
				a.equalValues(results3, ['C']);
			},
		);
		it.should('not next after completed', a => {
			const subject = new Subject<string>();
			const results: string[] = [];
			subject.subscribe({
				next: x => results.push(x),
				error: () => {
					/*noop*/
				},
				complete: () => results.push('C'),
			});
			subject.next('a');
			subject.complete();
			subject.next('b');
			a.equalValues(results, ['a', 'C']);
		});

		it.should('not next after error', a => {
			const error = new Error('wut?');
			const subject = new Subject<string>();
			const results: (string | Error)[] = [];
			subject.subscribe({
				next: x => results.push(x),
				error: err => results.push(err as Error),
			});
			subject.next('a');
			subject.error(error);
			subject.next('b');
			a.equalValues(results, ['a', error]);
		});
		it.should('finish error delivery before rethrowing a handler failure', a => {
			const source = new Subject<number>();
			const failure = new Error('handler');
			const original = new Error('source');
			let received;
			source.subscribe({
				error: () => {
					throw failure;
				},
			});
			source.subscribe({ error: e => (received = e) });

			let caught;
			try {
				source.error(original);
			} catch (e) {
				caught = e;
			}
			a.equal(caught, failure);
			a.equal(received, original);
		});
	});
});

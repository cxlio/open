import { cold, expectFinalValue, expectLog } from './util.js';
import { EMPTY, EmptyError, Subject, type Subscriber, of, first } from '../index.js';
import { spec } from '@cxl/spec';

export default spec('first', a => {
	a.should('finish when next errors the source', a =>
		expectFinalValue(a, first(), [42]),
	);

	a.should('apply the limit to each successive subscription', a => {
		const stream = of(1, 2, 3).pipe(first());
		expectLog(a, stream, '(1|)');
		expectLog(a, stream, '(1|)');
	});

	a.should('apply the limit independently to concurrent subscribers', a => {
		const source = new Subject<number>();
		const stream = source.pipe(first());
		const logs = [{ events: '' }, { events: '' }];
		logs.forEach(log => {
			stream.subscribe({
				next: value => (log.events += value),
				error: () => (log.events += '#'),
				complete: () => (log.events += '|'),
			});
		});

		source.next(1);
		for (const log of logs) a.equal(log.events, '1|');
		source.next(2);
		source.next(3);
		for (const log of logs) a.equal(log.events, '1|');
	});

	a.should('complete when next completes the source', a => {
		const source = new Subject<number>();
		let events = '';
		const sub = source.pipe(first()).subscribe({
			next(value) {
				events += value;
				source.complete();
			},
			error: () => (events += '#'),
			complete: () => (events += '|'),
		});

		source.next(42);
		a.equal(events, '42|');
		a.ok((sub as Subscriber<number>).closed);
	});

	a.should('forward a source error before the first value', a => {
		const source = new Subject<number>();
		const failure = new Error('source failure');
		let error: unknown;
		source.pipe(first()).subscribe({ error: err => (error = err) });
		source.error(failure);
		a.equal(error, failure);
	});

	a.should('report EmptyError for an empty source', a => {
		const errors: unknown[] = [];
		EMPTY.pipe(first()).subscribe({ error: err => errors.push(err) });
		a.equal(errors.length, 1);
		a.ok(errors[0] instanceof EmptyError);
	});

	// Test: Emit only the first value of an observable with multiple values
	a.should(
		'emit the first value of an observable with multiple values',
		a => {
			const e1 = cold('--a-----b----c---d--|');
			const e1subs = '^ !';
			const expected = '--(a|)'; // Emit the first value and complete

			expectLog(a, e1.pipe(first()), expected);
			a.equal(e1.subscriptions, e1subs);
		},
	);

	// Test: Complete with an error if the observable is empty
	a.should('error when the observable is empty', a => {
		const e1 = cold('------|');
		const e1subs = '^     !';
		const expected = '------#'; // Expect an EmptyError

		expectLog(a, e1.pipe(first()), expected);
		a.equal(e1.subscriptions, e1subs);
	});

	// Test: Handle reentrant emissions correctly
	a.should('complete despite reentrant emissions', a => {
		let completed = false;
		const source = new Subject<void>();
		source.pipe(first()).subscribe({
			next() {
				source.next(); // Reentrant emission
			},
			complete() {
				completed = true;
			},
		});
		source.next();
		a.ok(completed); // Ensure completion after the first emission
	});

	// Test: Complete with error if no values before the source completes
	a.should('error when no values emitted', a => {
		const e1 = cold('--|');
		const e1subs = '^ !';
		const expected = '--#'; // EmptyError expected

		expectLog(a, e1.pipe(first()), expected);
		a.equal(e1.subscriptions, e1subs);
	});
});

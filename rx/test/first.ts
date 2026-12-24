import { cold, expectLog } from './util.js';
import { EMPTY, EmptyError, Subject, of, first } from '../index.js';
import { spec } from '@cxl/spec';

export default spec('first', a => {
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

	a.should('report EmptyError for an empty source', a => {
		let error: unknown;
		EMPTY.pipe(first()).subscribe({ error: err => (error = err) });
		a.ok(error instanceof EmptyError);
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

import { cold, expectLog } from './util.js';
import { Subject, of, take } from '../index.js';
import { spec } from '@cxl/spec';

export default spec('take', a => {
	a.should('apply the limit to each successive subscription', a => {
		const stream = of(1, 2, 3).pipe(take(2));
		expectLog(a, stream, '(12|)');
		expectLog(a, stream, '(12|)');
	});

	a.should('apply the limit independently to concurrent subscribers', a => {
		const source = new Subject<number>();
		const stream = source.pipe(take(2));
		const logs = [{ events: '' }, { events: '' }];
		logs.forEach(log => {
			stream.subscribe({
				next: value => (log.events += value),
				error: () => (log.events += '#'),
				complete: () => (log.events += '|'),
			});
		});

		source.next(1);
		source.next(2);
		for (const log of logs) a.equal(log.events, '12|');
		source.next(3);
		for (const log of logs) a.equal(log.events, '12|');
	});

	a.should('take two values of an observable with many values', a => {
		const e1 = cold('--a-----b----c---d--|');
		const e1subs = '^       !';
		const expected = '--a-----(b|)';

		expectLog(a, e1.pipe(take(2)), expected);
		a.equal(e1.subscriptions, e1subs);
	});

	a.should('complete when the source is reentrant', a => {
		let completed = false;
		const source = new Subject<void>();
		source.pipe(take(5)).subscribe({
			next() {
				source.next();
			},
			complete() {
				completed = true;
			},
		});
		source.next();
		a.ok(completed);
	});

	a.should('be empty on take(0)', a => {
		const e1 = cold('--b----c---d--|');
		const e1subs = '^ !'; // Don't subscribe at all
		const expected = '--|';

		expectLog(a, e1.take(0), expected);
		a.equal(e1.subscriptions, e1subs);
	});
});

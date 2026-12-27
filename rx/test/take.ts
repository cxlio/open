import { cold, expectFinalValue, expectLog } from './util.js';
import { Subject, Subscriber, observable, of, take } from '../index.js';
import { spec } from '@cxl/spec';

export default spec('take', a => {
	for (const n of [1, 2]) {
		a.should(`finish when value ${n} errors the source at the limit`, a =>
			expectFinalValue(a, take(n), n === 1 ? [42] : [1, 42]),
		);
	}

	a.should('forward errors during the first of two values', a => {
		const source = new Subject<number>();
		const failure = new Error('early');
		let error: unknown;
		source.pipe(take(2)).subscribe({
			next: () => source.error(failure),
			error: err => (error = err),
		});
		source.next(1);
		a.equal(error, failure);
	});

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

	a.should('complete once when completion emits into the source', a => {
		for (const piped of [false, true]) {
			const source = new Subject<number>();
			const stream = piped ? source.pipe(take(1)) : source.take(1);
			const events: (number | string)[] = [];
			const sibling: number[] = [];
			let teardowns = 0;
			source.subscribe(value => sibling.push(value));
			const sub = stream.subscribe({
				next: value => events.push(value),
				complete() {
					events.push('done');
					source.next(2);
				},
			}) as Subscriber<number>;
			sub.signal.subscribe(() => teardowns++);

			source.next(1);
			a.ok(sub.closed);
			source.next(3);
			a.equalValues(events, [1, 'done']);
			a.equalValues(sibling, [1, 2, 3]);
			a.equal(teardowns, 1);
		}
	});

	a.should('ignore a source error during completion', a => {
		for (const piped of [false, true]) {
			const source = new Subject<number>();
			const stream = piped ? source.pipe(take(1)) : source.take(1);
			const events: unknown[] = [];
			const siblingErrors: unknown[] = [];
			let teardowns = 0;
			const sub = stream.subscribe({
				next: value => events.push(value),
				error: error => events.push(error),
				complete() {
					events.push('done');
					source.error('failed');
				},
			}) as Subscriber<number>;
			sub.signal.subscribe(() => teardowns++);
			source.subscribe({ error: error => siblingErrors.push(error) });

			source.next(1);
			a.equalValues(events, [1, 'done']);
			a.equalValues(siblingErrors, ['failed']);
			a.ok(sub.closed);
			a.equal(teardowns, 1);
		}
	});

	a.should('complete immediately without starting the source on take(0)', a => {
		for (const fail of [false, true]) {
			let starts = 0;
			const source = observable<number>(subscriber => {
				starts++;
				if (fail) subscriber.error('unexpected');
			});
			for (const stream of [source.take(0), source.pipe(take(0))]) {
				for (let i = 0; i < 2; i++) {
					let events = '';
					const sub = stream.subscribe({
						next: () => (events += 'n'),
						error: () => (events += '#'),
						complete: () => (events += '|'),
					});
					a.equal(events, '|');
					a.equal((sub as Subscriber<number>).closed, true);
					a.equal(starts, 0);
				}
			}
		}
	});
});

import { cold, expectLog } from './util.js';
import { Observable, publishLast, subject, type Signal, type Subscription } from '../index.js';
import { spec } from '@cxl/spec';

export default spec('publishLast', it => {
	it.should('emit last notification of a simple source Observable', a => {
		const source = cold('--1-2---3-4--5-|');
		const sourceSubs = '^              !';
		const published = source.pipe(publishLast());
		const expected = '---------------(5|)';

		expectLog(a, published, expected);
		a.equal(source.subscriptions, sourceSubs);
	});

	it.should('multicast the same values to multiple observers', a => {
		const source = cold('-1-2-3----4-|');
		const sourceSubs = '^           !';
		const published = source.pipe(publishLast());
		const o1 = published.mergeMap(a => cold('a|', { a }));
		const expected1 = '------------4|';
		const o2 = published.mergeMap(b => cold('b|', { b }));
		const expected2 = '4|';
		const o3 = published.mergeMap(c => cold('c|', { c }));
		const expected3 = '4|';

		expectLog(a, o1, expected1);
		expectLog(a, o2, expected2);
		expectLog(a, o3, expected3);

		a.equal(source.subscriptions, sourceSubs);
	});

	it.should('complete remaining listeners when final delivery throws', a => {
		const input = subject<number>();
		const failure = new Error('listener failed');
		let starts = 0;
		const published = new Observable<number>(subscriber => {
			starts++;
			input.subscribe(subscriber);
		}).pipe(publishLast());
		const first: Subscription & { closed?: boolean } = published.subscribe(() => {
			throw failure;
		});
		const events: unknown[] = [];
		const second: Subscription & { closed?: boolean; signal?: Signal } = published.subscribe({
			next: value => events.push(value),
			complete: () => events.push('complete'),
		});
		second.signal?.subscribe(() => events.push('teardown'));

		input.next(42);
		let caught: unknown;
		try {
			input.complete();
		} catch (error) {
			caught = error;
		}
		a.equal(caught, failure);
		a.ok(first.closed);
		a.ok(second.closed);
		a.equalValues(events, [42, 'complete', 'teardown']);

		const late: unknown[] = [];
		published.subscribe({
			next: value => late.push(value),
			complete: () => late.push('complete'),
		});
		a.equalValues(late, [42, 'complete']);
		a.equal(starts, 1);
	});

	it.should('multicast an empty source', a => {
		const source = cold('|');
		const sourceSubs = '(^!)';
		const published = source.publishLast();
		const expected = '|';

		expectLog(a, published, expected);
		a.equal(source.subscriptions, sourceSubs);
	});

	it.should('multicast a throw source', a => {
		const source = cold('#');
		const sourceSubs = '(^!)';
		const published = source.publishLast();
		const expected = '#';

		expectLog(a, published, expected);
		a.equal(source.subscriptions, sourceSubs);
	});

	it.should('send the same failure to current and late subscribers', a => {
		const input = subject<number>();
		const failure = new Error('source failed');
		let subscriptions = 0;
		let teardowns = 0;
		const published = new Observable<number>(subscriber => {
			subscriptions++;
			subscriber.signal.subscribe(() => teardowns++);
			input.subscribe(subscriber);
		}).publishLast();

		function observe() {
			const events: unknown[] = [];
			const sub: Subscription & { closed?: boolean } = published.subscribe({
				next: () => events.push('next'),
				error: error => events.push(error),
				complete: () => events.push('complete'),
			});
			return () => {
				a.equal(events.length, 1);
				a.equal(events[0], failure);
				a.ok(sub.closed);
			};
		}

		const checkFirst = observe();
		const checkSecond = observe();
		input.next(42);
		input.error(failure);
		const checkLate = observe();

		checkFirst();
		checkSecond();
		checkLate();
		a.equal(subscriptions, 1);
		a.equal(teardowns, 1);
	});

	for (const outcome of ['completion', 'failure', 'restart']) {
		it.should(`handle ${outcome} after the first listener leaves`, a => {
			const input = subject<number>();
			const failure = new Error('source failed');
			let starts = 0;
			let stops = 0;
			const published = new Observable<number>(subscriber => {
				starts++;
				subscriber.signal.subscribe(() => stops++);
				input.subscribe(subscriber);
			}).pipe(publishLast());

			function listen() {
				const events: unknown[] = [];
				const sub: Subscription & { closed?: boolean } = published.subscribe({
					next: value => events.push(value),
					error: error => events.push(error),
					complete: () => events.push('complete'),
				});
				return { events, sub };
			}

			const first = listen();
			let current = listen();
			input.next(1);
			first.sub.unsubscribe();
			a.equal(stops, 0);
			if (outcome === 'restart') {
				current.sub.unsubscribe();
				a.equal(stops, 1);
				current = listen();
			} else input.next(2);
			a.equal(current.events.length, 0);
			if (outcome === 'failure') input.error(failure);
			else input.complete();

			for (const { events, sub } of [current, listen()]) {
				a.ok(sub.closed);
				if (outcome === 'failure') {
					a.equal(events.length, 1);
					a.equal(events[0], failure);
				} else if (outcome === 'restart') a.equalValues(events, ['complete']);
				else a.equalValues(events, [2, 'complete']);
			}
			a.equal(first.events.length, 0);
			a.equal(starts, outcome === 'restart' ? 2 : 1);
			a.equal(stops, starts);
		});
	}

	it.should('multicast one observable to multiple observers', a => {
		const results1: number[] = [];
		const results2: number[] = [];
		let subscriptions = 0;

		const source = new Observable<number>(observer => {
			subscriptions++;
			observer.next(1);
			observer.next(2);
			observer.next(3);
			observer.next(4);
			observer.complete();
		});

		const connectable = source.pipe(publishLast());

		connectable.subscribe(x => {
			results1.push(x);
		});

		connectable.subscribe(x => {
			results2.push(x);
		});

		a.equalValues(results1, [4]);
		a.equalValues(results2, [4]);
		a.equal(subscriptions, 1);
	});
});

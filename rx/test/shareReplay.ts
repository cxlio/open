import { spec } from '@cxl/spec';
import {
	Subject,
	observable,
	shareReplay,
	take,
	type Subscriber,
	type Subscription,
} from '../index.js';

export default spec('shareReplay', it => {
	it.should('replay rotated history before live values', a => {
		const source = new Subject<number>();
		const shared = source.pipe(shareReplay(3));
		shared.subscribe();
		for (let i = 1; i <= 11; i++) source.next(i);
		const values: number[] = [];
		shared.subscribe(value => values.push(value));
		source.next(12);
		source.next(13);
		a.equalValues(values, [9, 10, 11, 12, 13]);
		source.complete();
	});

	for (const terminal of ['complete', 'error']) {
		it.should('isolate a throwing live listener before ' + terminal, a => {
			const timers = globalThis as typeof globalThis & {
				setTimeout: (fn: () => void) => number;
			};
			const reports: (() => void)[] = [];
			a.mock(timers, 'setTimeout', fn => reports.push(fn));
			let starts = 0;
			let stops = 0;
			let source!: Subscriber<number>;
			const shared = observable<number>(subscriber => {
				starts++;
				source = subscriber;
				subscriber.signal.subscribe(() => stops++);
			}).pipe(shareReplay(1));

			const failure = new Error('listener');
			let calls = 0;
			shared.subscribe(() => {
				calls++;
				throw failure;
			});
			function observe() {
				const events: unknown[] = [];
				shared.subscribe({
					next: value => events.push(value),
					error: error => events.push(error),
					complete: () => events.push('complete'),
				});
				return events;
			}

			const live = observe();
			source.next(1);
			const end = terminal === 'error' ? new Error('source') : 'complete';
			if (end === 'complete') {
				source.next(2);
				source.complete();
			} else source.error(end);
			const late = observe();

			a.equal(calls, 1);
			a.equal(starts, 1);
			a.equal(stops, 1);
			a.equal(live.pop(), end);
			a.equal(late.pop(), end);
			a.equalValues(live, end === 'complete' ? [1, 2] : [1]);
			a.equalValues(late, end === 'complete' ? [2] : [1]);
			a.equal(reports.length, 1);
			let reported: unknown;
			try {
				reports[0]?.();
			} catch (error) {
				reported = error;
			}
			a.equal(reported, failure);
		});
	}

	for (const warm of [true, false]) {
		const cache = warm ? 'warm' : 'cold';
		it.should(`stop work after take(1) with a ${cache} cache`, a => {
			let starts = 0;
			let stops = 0;
			let work = 0;
			const shared = observable<number>(subscriber => {
				starts++;
				subscriber.signal.subscribe(() => stops++);
				for (let i = 0; i < 5 && !subscriber.closed; i++)
					subscriber.next(++work);
			}).pipe(shareReplay(1));

			if (warm) shared.subscribe().unsubscribe();
			const values: number[] = [];
			const once = shared.pipe(take(1));
			once.subscribe(value => values.push(value));
			once.subscribe(value => values.push(value));
			a.equal(values.join(), warm ? '5,5' : '1,1');
			a.equal(starts, 1);
			a.equal(work, warm ? 5 : 1);
			a.equal(stops, 1);

			const live = shared.subscribe(value => values.push(value));
			a.equal(starts, 2);
			a.equal(stops, 1);
			a.equal(
				values.slice(2).join(),
				warm ? '5,6,7,8,9,10' : '1,2,3,4,5,6',
			);
			live.unsubscribe();
			a.equal(stops, 2);
		});
	}

	it.should('connect once when a listener joins during replay', a => {
		let starts = 0;
		let stops = 0;
		const shared = observable<number>(subscriber => {
			subscriber.signal.subscribe(() => stops++);
			if (++starts === 1) {
				subscriber.next(1);
				subscriber.next(2);
			} else subscriber.next(3);
		}).pipe(shareReplay(2));

		shared.subscribe().unsubscribe();
		const replay: number[] = [];
		const values: number[] = [];
		let live!: Subscription;
		shared.pipe(take(2)).subscribe(value => {
			replay.push(value);
			if (value === 1) live = shared.subscribe(v => values.push(v));
		});
		a.equal(starts, 2);
		a.equal(replay.join(), '1,2');
		a.equal(values.join(), '1,2,3');
		a.equal(stops, 1);
		live.unsubscribe();
		a.equal(stops, 2);
	});

	it.should('connect surviving listeners when replay throws', a => {
		let starts = 0;
		let stops = 0;
		let emit!: (value: number) => void;
		const shared = observable<number>(subscriber => {
			subscriber.signal.subscribe(() => stops++);
			emit = value => subscriber.next(value);
			emit(++starts);
		}).pipe(shareReplay(1));

		shared.subscribe().unsubscribe();
		const failure = 'replay failed';
		const nested: number[] = [];
		let live!: Subscription;
		a.throws(() => {
			shared.subscribe(() => {
				live = shared.subscribe(value => nested.push(value));
				throw failure;
			});
		}, failure);
		a.equal(starts, 2);
		a.equal(nested.join(), '1,2');

		const later: number[] = [];
		const next = shared.subscribe(value => later.push(value));
		a.equal(later.join(), '2');
		a.equal(starts, 2);
		emit(3);
		a.equal(nested.join(), '1,2,3');
		a.equal(later.join(), '2,3');
		live.unsubscribe();
		a.equal(stops, 1);
		next.unsubscribe();
		a.equal(stops, 2);
	});

	it.should('wait for new demand when the only listener throws during replay', a => {
		let starts = 0;
		const shared = observable<number>(subscriber => {
			subscriber.next(++starts);
		}).pipe(shareReplay(1));

		shared.subscribe().unsubscribe();
		const failure = 'replay failed';
		a.throws(() => {
			shared.subscribe(() => {
				throw failure;
			});
		}, failure);
		a.equal(starts, 1);
		const values: number[] = [];
		const live = shared.subscribe(value => values.push(value));
		a.equal(values.join(), '1,2');
		a.equal(starts, 2);
		live.unsubscribe();
	});

	for (const failReplay of [true, false]) {
		const origin = failReplay ? 'replay' : 'source';
		it.should('preserve the ' + origin + ' error on failed reconnect', a => {
			let starts = 0;
			const sourceError = 'source failed';
			const replayError = 'replay failed';
			const shared = observable<number>(subscriber => {
				if (++starts === 1) subscriber.next(1);
				else subscriber.error(sourceError);
			}).pipe(shareReplay(1));

			shared.subscribe().unsubscribe();
			a.throws(() => {
				shared.subscribe(() => {
					if (failReplay) {
						shared.subscribe();
						throw replayError;
					}
				});
			}, failReplay ? replayError : sourceError);
			a.equal(starts, 2);
			a.throws(() => shared.subscribe(), sourceError);
			a.equal(starts, 2);
		});
	}

	it.should('reconnect after the last listener leaves', a => {
		let starts = 0;
		let stops = 0;
		let emit!: (value: number) => void;
		const shared = observable<number>(subscriber => {
			starts++;
			emit = value => subscriber.next(value);
			subscriber.signal.subscribe(() => stops++);
		}).pipe(shareReplay(1));

		const first = shared.subscribe();
		emit(1);
		first.unsubscribe();
		a.equal(stops, 1);

		const b: number[] = [];
		const second = shared.subscribe(value => b.push(value));
		emit(2);
		a.equal(b.join(), '1,2');
		a.equal(starts, 2);
		a.equal(stops, 1);

		const c: number[] = [];
		const third = shared.subscribe(value => c.push(value));
		a.equal(c.join(), '2');
		a.equal(starts, 2);
		second.unsubscribe();
		a.equal(stops, 1);
		emit(3);
		a.equal(c.join(), '2,3');
		a.equal(b.join(), '1,2');
		third.unsubscribe();
		a.equal(stops, 2);

		const d: number[] = [];
		const fourth = shared.subscribe(value => d.push(value));
		emit(4);
		a.equal(d.join(), '3,4');
		a.equal(starts, 3);
		fourth.unsubscribe();
		a.equal(stops, 3);
	});

	for (const terminal of ['complete', 'error']) {
		it.should('replay the last value and ' + terminal, a => {
			let starts = 0;
			const shared = observable<number>(subscriber => {
				starts++;
				subscriber.next(1);
				if (terminal === 'error') subscriber.error('error');
				else subscriber.complete();
			}).pipe(shareReplay(1));

			shared.subscribe({ error: () => undefined });
			const events: unknown[] = [];
			shared.subscribe({
				next: value => events.push(value),
				error: err => events.push(err),
				complete: () => events.push('complete'),
			});
			a.equal(events.join(), '1,' + terminal);
			a.equal(starts, 1);
		});
	}
});

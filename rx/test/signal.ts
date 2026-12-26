import { spec } from '@cxl/spec';
import {
	EMPTY,
	Signal,
	Subject,
	finalize,
	observable,
	publishLast,
	shareReplay,
	throwError,
} from '../index.js';

export default spec('Signal', it => {
	it.should('release finished registrations while a sibling stays live', a => {
		const cancel = new Signal();
		let registrations = 0;
		const signal = observable<void>(sub => {
			registrations++;
			const registration = cancel.subscribe(() => sub.next());
			sub.signal.subscribe(() => {
				registration.unsubscribe();
				registrations--;
			});
		});
		const source = new Subject<number>();
		let stops = 0;
		const values: number[] = [];
		source.pipe(finalize(() => stops++)).subscribe({
			signal,
			next: value => values.push(value),
		});
		a.equal(registrations, 1);
		for (let i = 0; i < 10000; i++) EMPTY.subscribe({ signal });
		a.equal(registrations, 1);
		source.next(1);
		for (let i = 0; i < 10000; i++)
			source.subscribe({ signal }).unsubscribe();
		a.equal(registrations, 1);
		source.next(2);
		const failure = new Error('handled');
		throwError(failure).subscribe({
			signal,
			error: error => a.equal(error, failure),
		});
		a.equal(registrations, 1);
		source.next(3);
		a.equal(stops, 0);
		cancel.next();
		cancel.next();
		source.next(4);
		a.equal(values.join(), '1,2,3');
		a.equal(stops, 1);
		a.equal(registrations, 0);
	});

	it.should('release a cancellation source that emits during registration', a => {
		let stops = 0;
		const signal = observable<void>(sub => {
			sub.next();
			sub.signal.subscribe(() => stops++);
		});
		new Subject().subscribe({ signal });
		a.equal(stops, 1);
	});

	it.should('skip already cancelled listeners on a live signal', a => {
		const live = new Signal();
		const signal = new Signal();
		signal.next();
		let events = '';
		live.subscribe({ signal, next: () => (events += 'cancelled') });
		live.subscribe(() => (events += 'live'));
		live.next();
		a.equal(events, 'live');
	});

	it.should('tear down the source even when cancellation cleanup throws', a => {
		const signal = observable<void>(sub => {
			sub.signal.subscribe(() => {
				throw undefined;
			});
		});
		let stops = 0;
		const source = observable<void>(sub => {
			sub.signal.subscribe(() => {
				stops++;
				throw new Error('second');
			});
		});
		const subscription = source.subscribe({ signal });
		let caught: unknown = 'not thrown';
		try {
			subscription.unsubscribe();
		} catch (error) {
			caught = error;
		}
		a.equal(caught, undefined);
		subscription.unsubscribe();
		a.equal(stops, 1);
	});

	for (const callback of ['next', 'complete', 'error'] as const) {
		it.should(`preserve a thrown ${callback} failure through cleanup`, a => {
			const source = new Subject<void>();
			let stops = 0;
			const signal = observable<void>(sub => {
				sub.signal.subscribe(() => {
					stops++;
					throw new Error('cleanup');
				});
			});
			source.subscribe({
				signal,
				[callback]: () => {
					throw undefined;
				},
			});
			let caught: unknown = 'not thrown';
			try {
				if (callback === 'error') source.error(new Error('source'));
				else source[callback]();
			} catch (error) {
				caught = error;
			}
			a.equal(caught, undefined);
			a.equal(stops, 1);
		});
	}

	it.should('finish cleanup and rethrow the first failure', a => {
		const signal = new Signal();
		let events = '';
		signal.subscribe(() => {
			throw undefined;
		});
		signal.subscribe(() => {
			throw new Error('second');
		});
		signal.subscribe({
			next: () => (events += 'next'),
			complete: () => (events += '|'),
		});
		let failure: unknown = 'not thrown';
		try {
			signal.next();
		} catch (error) {
			failure = error;
		}
		a.equal(failure, undefined);
		signal.next();
		signal.subscribe(() => (events += 'late'));
		a.equal(events, 'next|late');
	});

	for (const operator of [shareReplay, publishLast]) {
		for (const terminal of ['error', 'complete']) {
			it.should(`detach after throwing cleanup in ${operator.name} before reconnecting to ${terminal}`, a => {
				const cleanup = new Error('cleanup');
				const failure = new Error('source');
				let starts = 0;
				let stops = 0;
				const stream = observable<number>(sub => {
					if (++starts === 1) {
						sub.signal.subscribe(() => {
							stops++;
							throw cleanup;
						});
					} else if (terminal === 'error') sub.error(failure);
					else {
						sub.next(42);
						sub.complete();
					}
				}).pipe(operator<number>());

				const first = stream.subscribe();
				a.throws(() => first.unsubscribe(), cleanup);
				first.unsubscribe();
				const events: unknown[] = [];
				stream.subscribe({
					next: value => events.push(value),
					error: error => events.push(error),
					complete: () => events.push('complete'),
				});
				a.equal(starts, 2);
				a.equal(stops, 1);
				if (terminal === 'error') {
					a.equal(events.length, 1);
					a.equal(events[0], failure);
				} else a.equal(events.join(), '42,complete');
			});
		}
	}
});

import { spec } from '@cxl/spec';
import { Signal, observable, publishLast, shareReplay } from '../index.js';

export default spec('Signal', it => {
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

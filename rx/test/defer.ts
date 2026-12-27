import { cold, expectLog } from './util.js';
import { defer, type Observer } from '../index.js';
import { spec } from '@cxl/spec';

export default spec('defer', it => {
	it.should('defer the creation of a simple observable', a => {
		const expected = '-a--b--c--|';
		const e1 = defer(() => cold('-a--b--c--|'));
		// Run Again
		expectLog(a, e1, expected);
	});

	it.should('allow unsubscribing early and explicitly', a => {
		const source = cold('--a--b--c--|');
		const sourceSubs = '^    !';
		const expected = '--a--(b|)';

		let finalized = 0;
		const e1 = defer(() => source.finalize(() => finalized++)).take(2);

		expectLog(a, e1, expected);
		a.equal(source.subscriptions, sourceSubs);
		a.equal(finalized, 1);
	});

	it.should('release external subscriptions independently', a => {
		let created = 0;
		const released: number[] = [];
		const source = defer(() => {
			const id = ++created;
			return {
				subscribe() {
					return { unsubscribe: () => released.push(id) };
				},
			};
		});

		a.equal(created, 0);
		const first = source.subscribe();
		const second = source.subscribe();
		a.equal(created, 2);
		a.equal(released.length, 0);
		second.unsubscribe();
		second.unsubscribe();
		a.equal(released.join(), '2');
		first.unsubscribe();
		a.equal(released.join(), '2,1');
	});

	for (const [mode, expected] of Object.entries({
		take: '1|',
		complete: '|',
		error: '#',
	})) {
		it.should('release a handle returned after synchronous ' + mode, a => {
			let cleanups = 0;
			const failure = new Error('failed');
			const source = defer<number>(() => ({
				subscribe(observer: Observer<number>) {
					if (mode === 'take') observer.next?.(1);
					else if (mode === 'complete') observer.complete?.();
					else observer.error?.(failure);
					return { unsubscribe: () => cleanups++ };
				},
			}));

			let events = '';
			const stream = mode === 'take' ? source.take(1) : source;
			const subscription = stream.subscribe({
				next: value => (events += value),
				complete: () => (events += '|'),
				error: error => {
					a.equal(error, failure);
					events += '#';
				},
			});
			a.equal(events, expected);
			a.equal(cleanups, 1);
			subscription.unsubscribe();
			a.equal(cleanups, 1);
		});
	}
});

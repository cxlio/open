import { cold, expectLog, logEvents, replaceValues } from './util.js';
import { exhaustMap, map, of, subject } from '../index.js';
import { spec } from '@cxl/spec';

export default spec('exhaustMap', it => {
	it.should('wait for the accepted inner after source completion', a => {
		const inner = subject<string>();
		const events: string[] = [];
		of(1, 2)
			.pipe(
				exhaustMap(value => {
					events.push(`project ${value}`);
					return inner;
				}),
			)
			.subscribe({
				next: value => events.push(value),
				complete: () => events.push('complete'),
			});

		a.equal(events.join(), 'project 1');
		inner.next('saved');
		a.equal(events.join(), 'project 1,saved');
		inner.complete();
		a.equal(events.join(), 'project 1,saved,complete');
	});

	it.should('forward an inner error after source completion', a => {
		const inner = subject();
		const events: unknown[] = [];
		of(1).pipe(exhaustMap(() => inner)).subscribe({
			error: error => events.push(error),
			complete: () => events.push('complete'),
		});
		inner.error('failed');
		a.equal(events.join(), 'failed');
	});

	for (const action of ['unsubscribe', 'source error']) {
		it.should(`cancel active work on ${action}`, a => {
			const source = subject<number>();
			const inner = subject<string>();
			const events: unknown[] = [];
			let cancelled = false;
			const work = inner.finalize(() => (cancelled = true));
			const subscription = source.pipe(exhaustMap(() => work)).subscribe({
				next: value => events.push(value),
				error: error => events.push(error),
				complete: () => events.push('complete'),
			});
			source.next(1);
			if (action === 'unsubscribe') {
				source.complete();
				a.equal(cancelled, false);
				subscription.unsubscribe();
			} else source.error('failed');

			a.equal(cancelled, true);
			inner.next('ignored');
			inner.complete();
			a.equal(events.join(), action === 'unsubscribe' ? '' : 'failed');
		});
	}

	it.should('map-and-flatten each item to an Observable', a => {
		const e1 = cold('--1-----3--5-------|');
		const e1subs = '^                  !';
		const e2 = cold('x-x-x|              ', { x: '10' });
		const expected = replaceValues('--x-x-x-y-y-y------|', {
			x: '10',
			y: '30',
			z: '50',
		});

		const result = e1.pipe(exhaustMap(x => e2.pipe(map(i => +i * +x))));

		expectLog(a, result, expected);
		a.equal(e1.subscriptions, e1subs);
	});

	it.should('handle outer throw', a => {
		const x = cold('--a--b--c--|');
		const e1 = cold('#');
		const { events } = logEvents(e1.pipe(exhaustMap(() => x)));
		a.equal(events, '#');
	});

	it.should('handle outer empty', a => {
		const x = cold('--a--b--c--|');
		const e1 = cold('|');
		const result = logEvents(e1.pipe(exhaustMap(() => x)));
		a.equal(result.events, '|');
	});

	it.should('handle outer never', a => {
		const x = cold('--a--b--c--|');
		const e1 = cold('-');
		const e1subs = '^';
		const expected = '-';

		const result = e1.pipe(exhaustMap(() => x));

		expectLog(a, result, expected);
		a.equal(x.subscriptions, '');
		a.equal(e1.subscriptions, e1subs);
	});

	it.should('raise error if project throws', a => {
		const e1 = cold('---x|');
		const result = e1.pipe(
			exhaustMap(() => {
				throw 'error';
			}),
		);
		const { events } = logEvents(result);
		a.equal(events, '---#');
	});
});

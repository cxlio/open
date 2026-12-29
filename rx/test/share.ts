import { cold, expectLog } from './util.js';
import {
	Observable,
	share,
	of,
	catchError,
	type Subscriber,
	type Subscription,
} from '../index.js';
import { spec } from '@cxl/spec';

export default spec('share', it => {
	it.should('should mirror a simple source Observable', a => {
		const source = cold('--1-2---3-4--5-|');
		const sourceSubs = '^              !';
		const expected = '--1-2---3-4--5-|';
		const shared = source.pipe(share());

		expectLog(a, shared, expected);
		a.equal(source.subscriptions, sourceSubs);
	});

	it.should('share a single subscription', a => {
		let subscriptionCount = 0;
		const obs = new Observable<never>(({ signal }) => {
			subscriptionCount++;
			signal.subscribe(() => subscriptionCount--);
		});

		const source = obs.pipe(share());
		a.equal(subscriptionCount, 0);
		const subscriptions = [source.subscribe(), source.subscribe()];
		a.equal(subscriptionCount, 1);
		subscriptions[0]?.unsubscribe();
		a.equal(subscriptionCount, 1);
		subscriptions[1]?.unsubscribe();
		a.equal(subscriptionCount, 0);
	});

	it.should('keep healthy listeners connected when a live listener throws', a => {
		const timers = globalThis as typeof globalThis & {
			setTimeout: (fn: () => void) => number;
		};
		const reports: (() => void)[] = [];
		a.mock(timers, 'setTimeout', fn => reports.push(fn));
		const failure = new Error('listener');
		const runs: Subscriber<number>[] = [];
		let releases = 0;
		let calls = 0;
		const shared = new Observable<number>(s => {
			runs.push(s);
			s.signal.subscribe(() => releases++);
		}).pipe(share());
		const events: string[] = [];
		const listen = (id: string) =>
			shared.subscribe({
				next: v => events.push(id + v),
				error: () => events.push(id + 'error'),
				complete: () => events.push(id + 'done'),
			});

		shared.subscribe(() => {
			calls++;
			throw failure;
		});
		listen('a');
		runs[0]?.next(1);
		listen('b');
		runs[0]?.next(2);
		a.equal(releases, 0);
		runs[0]?.complete();

		a.equal(events.join(), 'a1,a2,b2,adone,bdone');
		a.equal(runs.length, 1);
		a.equal(releases, 1);
		a.equal(calls, 1);
		a.equal(reports.length, 1);
		let reported: unknown;
		try {
			reports[0]?.();
		} catch (error) {
			reported = error;
		}
		a.equal(reported, failure);
	});

	it.should('forward the original source error once to each listener', a => {
		const failure = new Error('source');
		let source: Subscriber<number> | undefined;
		const shared = new Observable<number>(s => {
			source = s;
		}).pipe(share());
		const events: string[] = [];
		for (const id of ['a', 'b'])
			shared.subscribe({
				error: error => {
					a.equal(error, failure);
					events.push(id);
				},
				complete: () => events.push('done'),
			});

		source?.next(1);
		source?.error(failure);
		a.equal(events.join(), 'a,b');
	});

	it.should(
		'not change the output of the observable when error with cold observable',
		a => {
			const e1 = cold('---a--b--c--d--e--#');
			const e1subs = '^                 !';
			const expected = '---a--b--c--d--e--#';

			expectLog(a, e1.pipe(share()), expected);
			a.equal(e1.subscriptions, e1subs);
		},
	);

	it.should('replay when subscribed to cold observable', a => {
		const shared = of(1, 2, 3).pipe(share());

		expectLog(a, shared, '(123|)');
		expectLog(a, shared, '(123|)');
	});

	it.should('not reset upon resubscription if source completes', a => {
		const source = cold('---a--b--c-|');
		const sourceSubs = ['^          !', '^          !^          !'];
		const shared = source.pipe(share());
		const expected1 = '---a--b--c-|';
		const expected2 = '---a--b--c-|';

		expectLog(a, shared, expected1);
		a.equal(source.subscriptions, sourceSubs[0]);

		shared.subscribe();
		expectLog(a, shared, expected2);
		a.equal(source.subscriptions, sourceSubs[1]);
	});

	it.should('not resubscribe to source if already complete', a => {
		const source = cold('|');
		const sourceSubs = `(^!^!)`;
		const shared = source.pipe(share());
		const expected = '|';

		expectLog(a, shared, expected);
		expectLog(a, shared, expected);
		a.equal(source.subscriptions, sourceSubs);
	});

	for (const [mode, expected] of [
		['catchError', 'ok,done'],
		['error', 'error,ok,done'],
		['complete', 'first,complete,ok,done'],
	] as const) {
		it.should(`restart on immediate resubscription via ${mode}`, a => {
			let starts = 0;
			const events: string[] = [];
			const shared = new Observable<string>(s => {
				if (++starts === 1 && mode !== 'complete')
					return s.error('failed');
				s.next(starts === 1 ? 'first' : 'ok');
				s.complete();
			}).pipe(share());
			const observer = {
				next: (v: string) => events.push(v),
				error: () => events.push('unexpected error'),
				complete: () => events.push('done'),
			};

			if (mode === 'catchError')
				shared.pipe(catchError(() => shared)).subscribe(observer);
			else
				shared.subscribe({
					...observer,
					[mode]: () => {
						events.push(mode);
						shared.subscribe(observer);
					},
				});

			a.equal(starts, 2);
			a.equal(events.join(), expected);
		});
	}

	it.should('keep overlapping retries connected after the original error', a => {
		const runs: Subscriber<string>[] = [];
		const releases: number[] = [];
		const retries: Subscription[] = [];
		const events: string[] = [];
		const shared = new Observable<string>(s => {
			const run = runs.push(s);
			s.signal.subscribe(() => releases.push(run));
		}).pipe(share());

		for (const id of ['a', 'b'])
			shared.subscribe({
				error: err => {
					events.push(id + String(err));
					retries.push(shared.subscribe(v => events.push(id + v)));
				},
			});

		runs[0]?.error('failed');
		a.equal(events.join(), 'afailed,bfailed');
		a.equal(runs.length, 2);
		a.equal(releases.join(), '1');
		runs[1]?.next('ok');
		retries[0]?.unsubscribe();
		a.equal(releases.join(), '1');
		runs[1]?.next('again');
		a.equal(events.join(), 'afailed,bfailed,aok,bok,bagain');
		retries[1]?.unsubscribe();
		a.equal(releases.join(), '1,2');
	});
});

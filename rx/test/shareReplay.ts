import { spec } from '@cxl/spec';
import { observable, shareReplay } from '../index.js';

export default spec('shareReplay', it => {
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

import { spec } from '@cxl/spec';
import { ReplaySubject, Subject, shareReplay } from '../index.js';

export default spec('Replay capacity', it => {
	for (const api of ['ReplaySubject', 'shareReplay']) {
		function create(size?: number) {
			if (api === 'ReplaySubject') {
				const source = new ReplaySubject<number>(size);
				return { source, stream: source };
			}
			const source = new Subject<number>();
			return { source, stream: source.pipe(shareReplay(size)) };
		}

		it.should(`deliver only live values with ${api}(0)`, a => {
			const { source, stream } = create(0);
			const first: number[] = [];
			const second: number[] = [];
			stream.subscribe(v => first.push(v));
			for (let i = 0; i < 10_000; i++) source.next(i);
			a.equal(first.length, 10_000);
			a.equal(first.every((v, i) => v === i), true);
			stream.subscribe(v => second.push(v));
			a.equal(second.length, 0);
			source.next(10_000);
			a.equal(first.length, 10_001);
			a.equal(first[10_000], 10_000);
			a.equal(second.length, 1);
			a.equal(second[0], 10_000);
		});

		for (const terminal of ['complete', 'error']) {
			it.should(`replay only ${terminal} with ${api}(0)`, a => {
				const { source, stream } = create(0);
				const failure = new Error('failure');
				const events: unknown[] = [];
				stream.subscribe({ next() {}, error() {}, complete() {} });
				source.next(1);
				if (terminal === 'error') source.error(failure);
				else source.complete();
				stream.subscribe({
					next: v => events.push(v),
					error: err => events.push(err),
					complete: () => events.push('complete'),
				});
				a.equal(events.length, 1);
				a.equal(events[0], terminal === 'error' ? failure : 'complete');
			});
		}

		it.should(`preserve bounded and default history with ${api}`, a => {
			for (const size of [1, 2, undefined]) {
				const { source, stream } = create(size);
				const values: number[] = [];
				stream.subscribe();
				source.next(1);
				source.next(2);
				source.next(3);
				stream.subscribe(v => values.push(v));
				a.equal(values.join(), [1, 2, 3].slice(-(size ?? 3)).join());
			}
		});
	}
});

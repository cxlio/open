import { spec } from '@cxl/spec';
import { ReplaySubject, Subject, shareReplay, take } from '../index.js';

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

		for (const limited of [false, true]) {
			const mode = limited ? 'take(2)' : 'live delivery';
			it.should(`order reentrant updates with ${api}(2) and ${mode}`, a => {
				const { source, stream } = create(2);
				const original: number[] = [];
				const joining: number[] = [];
				const later: number[] = [];
				let completions = 0;
				stream.subscribe(v => original.push(v));
				source.next(1);
				source.next(2);

				const listener = limited ? stream.pipe(take(2)) : stream;
				listener.subscribe({
					next(v) {
						joining.push(v);
						if (v === 1) source.next(3);
					},
					complete: () => completions++,
				});
				stream.subscribe(v => later.push(v));

				a.equal(original.join(), '1,2,3');
				a.equal(joining.join(), limited ? '1,2' : '1,2,3');
				a.equal(completions, limited ? 1 : 0);
				a.equal(later.join(), '2,3');
			});
		}

		it.should(`drain nested updates before completion with ${api}(2)`, a => {
			const { source, stream } = create(2);
			stream.subscribe();
			source.next(1);
			source.next(2);
			let events = '';
			stream.subscribe({
				next(v) {
					events += v;
					if (v === 1) source.next(3);
					if (v === 3) {
						source.next(4);
						source.complete();
					}
				},
				complete: () => (events += '|'),
			});
			a.equal(events, '1234|');
		});

		it.should(`stop before the cached error with ${api}(1) and take(1)`, a => {
			const { source, stream } = create(1);
			const failure = new Error('failure');
			stream.subscribe({ error() {} });
			source.next(1);
			source.error(failure);

			const once = stream.pipe(take(1));
			for (let i = 0; i < 100; i++) {
				let events = '';
				const sub = once.subscribe({
					next: value => (events += value),
					error: () => (events += '#'),
					complete: () => (events += '|'),
				});
				a.equal(events, '1|');
				a.equal(Reflect.get(sub, 'closed'), true);
			}

			a.throws(() => stream.subscribe(), failure);
			const events: unknown[] = [];
			stream.subscribe({
				next: value => events.push(value),
				error: err => events.push(err),
				complete: () => events.push('complete'),
			});
			a.equal(events.length, 2);
			a.equal(events[0], 1);
			a.equal(events[1], failure);
		});

		it.should(`deliver the error through take(1) on empty ${api}(1)`, a => {
			const { source, stream } = create(1);
			const failure = new Error('failure');
			stream.subscribe({ error() {} });
			source.error(failure);
			const events: unknown[] = [];
			stream.pipe(take(1)).subscribe({
				next: value => events.push(value),
				error: err => events.push(err),
				complete: () => events.push('complete'),
			});
			a.equal(events.length, 1);
			a.equal(events[0], failure);
		});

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

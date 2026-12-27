import { spec } from '@cxl/spec';
import {
	catchError,
	exhaustMap,
	finalize,
	mergeMap,
	of,
	subject,
	switchMap,
	type Subscription,
} from '../index.js';

export default spec('projection during source completion', it => {
	for (const op of [mergeMap, switchMap, exhaustMap]) {
		it.should(`${op.name} deliver a projection error after source completion`, a => {
			const source = subject<number>();
			const failure = new Error('projection');
			const events: unknown[] = [];
			const sub: Subscription & { readonly closed?: boolean } = source.pipe(op(() => {
				source.complete();
				throw failure;
			})).subscribe({
				next: value => events.push(value),
				error: error => events.push(error),
				complete: () => events.push('done'),
			});

			source.next(1);
			a.equal(events.length, 1);
			a.equal(events[0], failure);
			a.ok(sub.closed);
		});

		it.should(`${op.name} allow recovery after source completion`, a => {
			const source = subject<number>();
			const events: unknown[] = [];
			source.pipe(
				op(() => {
					source.complete();
					throw new Error('projection');
				}),
				catchError(() => of(42)),
			).subscribe({
				next: value => events.push(value),
				complete: () => events.push('done'),
			});

			source.next(1);
			a.equalValues(events, [42, 'done']);
		});

		it.should(`${op.name} wait for a successful inner after source completion`, a => {
			const source = subject<number>();
			const inner = subject<number>();
			const events: unknown[] = [];
			source.pipe(op(() => {
				source.complete();
				return inner;
			})).subscribe({
				next: value => events.push(value),
				complete: () => events.push('done'),
			});

			source.next(1);
			inner.next(42);
			inner.complete();
			a.equalValues(events, [42, 'done']);
		});
	}

	it.should('cancel live mergeMap work when a later projection completes the source and throws', a => {
		const source = subject<number>();
		const inner = subject<number>();
		let cleanups = 0;
		const failure = new Error('projection');
		const sub: Subscription & { readonly closed?: boolean } = source.pipe(mergeMap(value => {
			if (value === 1) return inner.pipe(finalize(() => cleanups++));
			source.complete();
			throw failure;
		})).subscribe({ error: error => a.equal(error, failure) });

		source.next(1);
		a.equal(cleanups, 0);
		source.next(2);
		a.ok(sub.closed);
		a.equal(cleanups, 1);
	});
});

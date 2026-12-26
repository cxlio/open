import { spec, TestApi } from '@cxl/spec';
import { subject, take, throttleTime } from '../index.js';

function trackTimers(a: TestApi) {
	const timers = globalThis as typeof globalThis & {
		setTimeout: () => number;
		clearTimeout: (handle: number) => void;
	};
	const pending = new Set<number>();
	let id = 0;
	a.mock(timers, 'setTimeout', () => {
		pending.add(++id);
		return id;
	});
	a.mock(timers, 'clearTimeout', handle => {
		pending.delete(handle);
	});
	return pending;
}

export default spec('throttleTime', (suite: TestApi) => {
	suite.test('clears the timer when take(1) completes', a => {
		const pending = trackTimers(a);
		const source = subject<number>();
		const values: number[] = [];
		let completions = 0;
		source.pipe(throttleTime(60000), take(1)).subscribe({
			next: value => values.push(value),
			complete: () => completions++,
		});

		source.next(42);

		a.equalValues(values, [42]);
		a.equal(completions, 1);
		a.equal(pending.size, 0);
	});

	suite.test('clears the timer when next unsubscribes', a => {
		const pending = trackTimers(a);
		const source = subject<number>();
		const sub = source.pipe(throttleTime(60000)).subscribe({
			next: () => sub.unsubscribe(),
		});

		source.next(42);

		a.equal(pending.size, 0);
	});

	suite.test('emits after delay', a => {
		const time = a.mockSetTimeout();
		const source = subject<number>();
		const results: number[] = [];
		source.pipe(throttleTime(10)).subscribe({
			next: value => results.push(value),
		});

		source.next(1);
		source.next(2);
		time.advance(10);
		source.next(3);
		source.complete();

		a.equalValues(results, [1, 3]);
	});

	suite.test('ignores values during window', a => {
		const time = a.mockSetTimeout();
		const source = subject<number>();
		const results: number[] = [];
		source.pipe(throttleTime(30)).subscribe({
			next: value => results.push(value),
		});

		source.next(1);
		source.next(2);
		time.advance(5);
		source.complete();

		a.equalValues(results, [1]);
	});
});

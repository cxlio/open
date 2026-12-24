import { spec } from '@cxl/spec';
import { Observable, Subject, of, select } from '../index.js';
import { expectLog } from './util.js';

function record(source: Observable<number>) {
	const events: (number | string)[] = [];
	source.subscribe({
		next: value => events.push(value),
		error: () => events.push('#'),
		complete: () => events.push('|'),
	});
	return events;
}

export default spec('select', s => {
	s.test('resets comparison state for each cold subscription', a => {
		const selected = of(1, 1).pipe(select(x => x));
		expectLog(a, selected, '(1|)');
		expectLog(a, selected, '(1|)');
	});

	s.test('tracks concurrent subscribers independently', a => {
		const source = new Subject<number>();
		const selected = source.pipe(select(x => x));
		const first = record(selected);
		const second = record(selected);

		for (const value of [1, 1, 2, 2]) source.next(value);
		source.complete();

		a.equalValues(first, [1, 2, '|']);
		a.equalValues(second, [1, 2, '|']);
	});

	s.test('suppresses only consecutive equal mapped values per subscriber', a => {
		const source = new Subject<number>();
		const selected = source.pipe(select(x => Math.floor(x / 10)));
		const first = record(selected);
		const second = record(selected);

		for (const value of [10, 11, 20, 10]) source.next(value);
		source.complete();

		a.equalValues(first, [1, 2, 1, '|']);
		a.equalValues(second, [1, 2, 1, '|']);
	});
});

import { cold, expectLog, expectSetupTermination } from './util.js';
import { zip, from, subject, observable, EMPTY, of, throwError } from '../index.js';
import { spec } from '@cxl/spec';

export default spec('zip', it => {
	it.should('preserve input and tuple order across 512 sources', a => {
		const sources = Array.from({ length: 512 }, (_, column) =>
			from(Array.from({ length: 1000 }, (_, row) => row * 512 + column)),
		);
		let count = 0;
		let ordered = true;
		let completions = 0;

		zip(...sources).subscribe({
			next(tuple) {
				if (
					tuple.length !== sources.length ||
					tuple.some((value, i) => value !== count * 512 + i)
				) ordered = false;
				count++;
			},
			complete: () => completions++,
		});

		a.equal(ordered, true);
		a.equal(count, 1000);
		a.equal(completions, 1);
	});

	it.should('drain the shortest buffer on reentrant arrivals', a => {
		const last = subject<number>();
		const events: string[] = [];
		const tuples = zip(of(1, 2), of(3, 4, 5), last);
		tuples.subscribe({
			next(tuple) {
				events.push(tuple.join());
				if (tuple[0] === 1) {
					last.next(7);
					events.push('returned');
				}
			},
			complete: () => events.push('done'),
		});
		a.equal(events.length, 0);
		last.next(6);
		a.equal(events.join(';'), '1,3,6;2,4,7;done;returned');
		tuples.take(1).subscribe(tuple => events.push(tuple.join()));
		last.next(8);
		a.equal(events.at(-1), '1,3,8');
	});

	it.should('pair buffered undefined values before completing', a => {
		const values: (number | undefined)[] = [];
		let completed = 0;
		zip(from([undefined, 1, undefined]), of(1, 2, 3, 4)).subscribe({
			next: ([value]) => values.push(value),
			complete: () => completed++,
		});

		a.equal(values.length, 3);
		a.equal(values[0], undefined);
		a.equal(values[1], 1);
		a.equal(values[2], undefined);
		a.equal(completed, 1);
	});

	it.should('complete on an empty input while others are missing', a => {
		expectLog(a, zip(cold('-----'), cold('--|'), cold('----a')), '--|');
	});

	it.should('drain a large synchronous backlog in order', a => {
		const values = Array.from({ length: 100_000 }, (_, i) => i);
		let count = 0;
		let ordered = true;
		let completions = 0;

		zip(from(values), from(values)).subscribe({
			next([left, right]) {
				if (left !== count || right !== count) ordered = false;
				count++;
			},
			complete: () => completions++,
		});

		a.equal(ordered, true);
		a.equal(count, values.length);
		a.equal(completions, 1);
	});

	for (const limit of [false, true]) {
		const reason = limit ? 'take(1)' : 'exhausting a completed input';
		it.should(`stop the longer synchronous input after ${reason}`, a => {
			let sent = 0;
			let teardowns = 0;
			const longer = observable<number>(subs => {
				subs.signal.subscribe(() => teardowns++);
				while (!subs.closed && sent < 5) subs.next(++sent);
			});
			const pairs = zip(of('a', 'b'), longer);

			if (limit) expectLog(a, pairs.take(1), '(a,1|)');
			else expectLog(a, pairs, '(a,1b,2|)');
			a.equal(sent, limit ? 1 : 2);
			a.equal(teardowns, 1);
		});
	}

	it.should('skip later inputs after a synchronous error', a => {
		const error = new Error('failed');
		expectSetupTermination(a, zip, throwError(error), error);
	});

	it.should('combine synchronous values and complete once', a => {
		expectLog(a, zip(of(1), of(2)), '(1,2|)');
	});

	it.should('skip later inputs after synchronous completion', a => {
		expectSetupTermination(a, zip, EMPTY, 'complete');
	});

	it.should('combine a source with a second', a => {
		const a1 = cold('---1---2---3---');
		const asubs = '^';
		const b1 = cold('--4--5--6--7--8--');
		const bsubs = '^';
		const expected = '---1,4---2,5---3,6-----';

		expectLog(a, zip(a1, b1), expected);
		a.equal(a1.subscriptions, asubs);
		a.equal(b1.subscriptions, bsubs);
	});

	it.should('zip the provided observables', a => {
		const expected = ['a1', 'b2', 'c3'];
		const done = a.async();
		let i = 0;

		zip(from(['a', 'b', 'c']), from([1, 2, 3]))
			.map(([A, B]) => A + B)
			.subscribe({
				next: (x: string) => {
					a.equal(x, expected[i++]);
				},
				complete: done,
			});
	});

	it.should(
		'end once one observable completes and its buffer is empty',
		a => {
			const e1 = cold('---a--b--c--|               ');
			const e1subs = '^           !';
			const e2 = cold('------d----e----f--------|  ');
			const e2subs = '^                 !';
			const e3 = cold('--------h----i----j---------'); // doesn't complete
			const e3subs = '^                 !';
			const expected = '--------a,d,h----b,e,i----(c,f,j|)'; // e1 complete and buffer empty

			expectLog(a, zip(e1, e2, e3), expected);
			a.equal(e1.subscriptions, e1subs);
			a.equal(e2.subscriptions, e2subs);
			a.equal(e3.subscriptions, e3subs);
		},
	);

	it.should(
		'end once one observable nexts and zips value from completed other observable whose buffer is empty',
		a => {
			const e1 = cold('---a--b--c--|             ');
			const e1subs = '^           !';
			const e2 = cold('------d----e----f|        ');
			const e2subs = '^                !';
			const e3 = cold('--------h----i----j-------'); // doesn't complete
			const e3subs = '^                 !';
			const expected = '--------a,d,h----b,e,i----(c,f,j|)'; // e2 buffer empty and signaled complete

			expectLog(a, zip(e1, e2, e3), expected);
			a.equal(e1.subscriptions, e1subs);
			a.equal(e2.subscriptions, e2subs);
			a.equal(e3.subscriptions, e3subs);
		},
	);

	it.should('work with two nevers', a => {
		const e1 = cold('-');
		const e1subs = '^';
		const e2 = cold('-');
		const e2subs = '^';
		const expected = '-';

		expectLog(a, zip(e1, e2), expected);
		a.equal(e1.subscriptions, e1subs);
		a.equal(e2.subscriptions, e2subs);
	});

	it.should('work with never and empty', a => {
		const e1 = cold('-');
		const e1subs = '(^!)';
		const e2 = cold('|');
		const e2subs = '(^!)';
		const expected = '|';

		expectLog(a, zip(e1, e2), expected);
		a.equal(e1.subscriptions, e1subs);
		a.equal(e2.subscriptions, e2subs);
	});

	it.should('work with two sources that eventually raise errors', a => {
		const e1 = cold('--w-----#----', { w: '1' }, 'err1');
		const e1subs = '^       !';
		const e2 = cold('-----z-----#-', { z: '2' }, 'err2');
		const e2subs = '^       !';
		const expected = '-----1,2--#';

		expectLog(a, zip(e1, e2), expected);
		a.equal(e1.subscriptions, e1subs);
		a.equal(e2.subscriptions, e2subs);
	});

	it.should(
		'return EMPTY if passed an empty array as the only argument',
		a => {
			const results: string[] = [];
			zip().subscribe({
				next: () => {
					throw new Error('should not emit');
				},
				complete: () => {
					results.push('done');
				},
			});

			a.equal(results[0], 'done');
		},
	);

	it.should(
		'work when one source observable emits but other completes without emitting',
		a => {
			const e1 = cold('---a---b---c---|');
			const e1subs = '(^!)';
			const e2 = cold('|');
			const e2subs = '(^!)';
			const expected = '|'; // Should complete immediately since one completes before emitting

			expectLog(a, zip(e1, e2), expected);
			a.equal(e1.subscriptions, e1subs);
			a.equal(e2.subscriptions, e2subs);
		},
	);

	it.should(
		'work when one source observable produces more values than the others',
		a => {
			const e1 = cold('---a---b---c---|');
			const e1subs = '^          !';
			const e2 = cold('---x---y---|');
			const e2subs = '^          !';
			const expected = '---a,x---b,y---|';

			expectLog(a, zip(e1, e2), expected);
			a.equal(e1.subscriptions, e1subs);
			a.equal(e2.subscriptions, e2subs);
		},
	);
	it.should(
		'work when zipped with an observable that errors before emitting',
		a => {
			const e1 = cold('---a--|');
			const e1subs = '^  !';
			const e2 = cold('---#');
			const e2subs = '^  !';
			const expected = '---#'; // Should emit the error from the second observable

			expectLog(a, zip(e1, e2), expected);
			a.equal(e1.subscriptions, e1subs);
			a.equal(e2.subscriptions, e2subs);
		},
	);
});

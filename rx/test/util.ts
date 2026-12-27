import {
	Observable,
	defer,
	of,
	BehaviorSubject,
	Subject,
	type Operator,
	type Subscriber,
	tap,
	toPromise,
} from '../index.js';

import type { TestApi } from '@cxl/spec';

interface Log {
	events: string;
}

class Scheduler extends BehaviorSubject<number> {
	run() {
		let maxCycles = 100;
		while (this.observers.size && maxCycles-- > 0) {
			this.next(this.value + 1);
		}
		eof$.next(this.value);
		this.next(0);
	}
}

const scheduler = new Scheduler(0);
const eof$ = new Subject<number>();

function logOperator() {
	const log: Log = { events: '' };
	let events: string[] = [];
	let time = scheduler.value;

	function flush(schedulerTime = scheduler.value) {
		let diff = schedulerTime - time;
		if (events.length) {
			log.events +=
				events.length > 1 ? `(${events.join('')})` : events[0];
			events = [];
			diff--;
		}
		if (diff > 0) log.events += '-'.repeat(diff);
	}

	function emit(ev: string) {
		const diff = scheduler.value - time;
		if (diff) {
			flush();
			time = scheduler.value;
		}

		events.push(ev);
	}

	return (source: Observable<unknown>) =>
		new Observable<Log>(subscriber => {
			const eofSub = eof$.subscribe(t => {
				flush(t);
				subscriber.next(log);
				subscriber.complete();
			});
			subscriber.signal.subscribe(() => eofSub.unsubscribe());
			source.subscribe({
				next(val) {
					emit(String(val));
				},
				error() {
					emit('#');
					flush();
					subscriber.next(log);
					subscriber.complete();
				},
				complete() {
					emit('|');
					flush();
					subscriber.next(log);
					subscriber.complete();
				},
				signal: subscriber.signal,
			});
		});
}

export function logEvents(observable: Observable<unknown>) {
	let result: Log | undefined;
	observable.pipe(logOperator()).subscribe(value => {
		result = value;
	});
	scheduler.run();
	if (!result) throw new Error('Expected observable log');
	return result;
}

export function expectLog(
	a: TestApi,
	obs: Observable<unknown>,
	events: string,
) {
	a.equal(logEvents(obs).events, events);
}

class ColdObservable extends Observable<string> {
	subscriptions = '';
	time = scheduler.value;
	lastLogPos = 0;

	constructor(
		stream: string,
		values?: Record<string, string>,
		error?: unknown,
	) {
		super(subs => {
			this.log('^');
			let emitUnsub = true;
			const iter = stream[Symbol.iterator]();

			function handleEvent(value: string) {
				if (value === '|') subs.complete();
				else if (value === '#') subs.error(error);
				else if (value !== '-')
					subs.next(values?.[value] || value);
			}

			function handleGroup() {
				const n = iter.next();
				if (n.value && n.value !== ')') {
					handleEvent(n.value);
					handleGroup();
				}
			}

			function next() {
				const { done, value } = iter.next();

				if (done) {
					emitUnsub = false;
					inner.unsubscribe();
				} else if (value === '(') handleGroup();
				else handleEvent(value);
			}

			const inner = scheduler.subscribe(next);
			subs.signal.subscribe(() => {
				if (emitUnsub) this.log('!');
				inner.unsubscribe();
			});
		});
	}

	/**
	 * The `log` method is responsible for maintaining a textual representation of the
	 * subscription's activity over simulated time, stored in the `subscriptions` string.
	 *
	 * - If the time difference (`diff`) since the last recorded event is zero and
	 *   there are already logged subscriptions, it updates the previous event by
	 *   wrapping it in parentheses, grouping it with the new event (`ev`).
	 * - If the time difference (`diff`) is greater than zero, it appends spaces to
	 *   represent the passage of time and logs the new event.
	 */
	log(ev: string) {
		const diff = scheduler.value - this.time;
		const subs = this.subscriptions;
		if (diff === 0 && subs.length)
			this.subscriptions =
				subs.charAt(this.lastLogPos) === '('
					? subs.slice(0, subs.length - 1) + ev + ')'
					: subs.slice(0, this.lastLogPos) +
					  '(' +
					  subs.slice(this.lastLogPos) +
					  ev +
					  ')';
		else {
			this.subscriptions +=
				(diff > 0 ? ' '.repeat(diff - (subs ? 1 : 0)) : '') + ev;
			this.lastLogPos = this.subscriptions.length - ev.length;
		}
		this.time = scheduler.value;
	}
}

export function cold(
	stream: string,
	values?: Record<string, string>,
	error?: unknown,
) {
	return new ColdObservable(stream, values, error);
}

export function replaceValues(src: string, values: Record<string, string>) {
	return src.replace(/./g, c => values[c] || c);
}

export function expectSetupTermination(
	a: TestApi,
	combine: (...inputs: Observable<unknown>[]) => Observable<unknown>,
	terminal: Observable<never>,
	expected: Error | 'complete',
) {
	let starts = 0;
	let teardowns = 0;
	const active = new Observable(subs => {
		subs.signal.subscribe(() => teardowns++);
	});
	const later = defer(() => {
		starts++;
		return of(1);
	});

	for (const prefix of [[], [active]]) {
		const events: unknown[] = [];
		combine(...prefix, terminal, later).subscribe({
			next: value => events.push(value),
			error: error => events.push(error),
			complete: () => events.push('complete'),
		});
		a.equal(events.length, 1);
		a.equal(events[0], expected);
	}
	a.equal(teardowns, 1);
	a.equal(starts, 0);
}

export async function expectFinalValue(
	a: TestApi,
	limit: Operator<number>,
	values: number[],
) {
	const source = new Subject<number>();
	const events: unknown[] = [];
	const errors: unknown[] = [];
	let teardowns = 0;
	const last = values.at(-1);
	const sub = source.pipe(limit).subscribe({
		next(value) {
			events.push(value);
			if (value === last) source.error('later');
		},
		error: error => events.push(error),
		complete: () => events.push('done'),
	}) as Subscriber<number>;
	sub.signal.subscribe(() => teardowns++);
	source.subscribe({ error: error => errors.push(error) });

	for (const value of values) source.next(value);
	a.equalValues(events, [...values, 'done']);
	a.equalValues(errors, ['later']);
	a.ok(sub.closed);
	a.equal(teardowns, 1);

	const other = new Subject<number>();
	const result = toPromise(other.pipe(limit, tap(value => {
		if (value === last) other.error('later');
	})));
	for (const value of values) other.next(value);
	a.equal(await result, last);
}

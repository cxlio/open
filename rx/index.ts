declare const setTimeout: (fn: () => unknown, n?: number) => number;
declare const clearTimeout: (n: number) => void;
declare const setInterval: (fn: () => unknown, n?: number) => number;
declare const clearInterval: (n: number) => void;

type NextFunction<T> = (val: T) => void;
type ErrorFunction = (err: unknown) => void;
type CompleteFunction = () => void;
type SubscribeFunction<T> = (subscription: Subscriber<T>) => void;
type Merge<T> = T extends Observable<infer U> ? U : never;
type ObservableT<T> = T extends Observable<infer U> ? U : never;
type PickObservable<T> = {
	[P in keyof T]: T[P] extends Observable<unknown>
		? ObservableT<T[P]>
		: never;
};
type CombineResult<R extends Observable<unknown>[]> = R extends (infer U)[]
	? Observable<Merge<U>>
	: never;

export type Operator<T, T2 = T> = (observable: Observable<T>) => Observable<T2>;
export type ObservableInput<T> = Iterable<T> | Promise<T> | Observable<T>;
export type ReadonlyBehaviorSubject<T> = Observable<T> & { readonly value: T };

export interface Observer<T> {
	/**
	 * The `next` property allows the observer to react to each value emitted by the Observable.
	 */
	next?: NextFunction<T>;

	/**
	 * The `error` property within the `Observer` interface is an optional method
	 * that handles errors from the Observable's execution.
	 *
	 * - Providing an error handler here allows Observers to manage exceptions locally
	 *   without propagating them further up the execution chain.
	 */
	error?: ErrorFunction;

	/**
	 * The `complete` property within the `Observer` interface is an optional method
	 * that signals the successful completion of the Observable's emission sequence.
	 *
	 * - If provided, it will be invoked when the Observable has finished emitting all values without an error.
	 * - This is particularly useful for cleaning up resources or triggering follow-up logic.
	 */
	complete?: CompleteFunction;

	/**
	 * The `signal` property is an optional Observable that provides a mechanism for external cancellation.
	 */
	signal?: Observable<void>;
}

export interface Subscribable<T> {
	subscribe(observer: Observer<T>): Subscription;
}

type NextObserver<T> = NextFunction<T> | Observer<T> | undefined;
export type Subscriber<T> = ReturnType<typeof Subscriber<T>>;

export interface Subscription {
	unsubscribe(): void;
}

// Represents the initial state
const Undefined = Symbol('undefined');

function storedValue<T>(value: T | typeof Undefined): T;
function storedValue<T>(value: T | typeof Undefined) {
	if (value === Undefined) throw new Error('Value not initialized');
	return value;
}

export function Subscriber<T>(
	observer: Observer<T>,
	subscribe?: SubscribeFunction<T>,
) {
	let closed = false;
	let terminating = false;
	let cancellation: Subscription | undefined;

	const result = {
		error,
		unsubscribe,
		get closed() {
			return closed;
		},
		signal: new Signal(),
		next(val: T) {
			if (closed || terminating) return;
			try {
				observer.next?.(val);
			} catch (e) {
				error(e);
			}
		},
		complete() {
			if (!closed && !terminating) {
				terminating = true;
				try {
					observer.complete?.();
				} catch (error) {
					return finish({ error });
				}
				unsubscribe();
			}
		},
	};

	cancellation = observer.signal?.subscribe(unsubscribe);
	if (result.closed) {
		releaseCancellation();
		return result;
	}

	function releaseCancellation() {
		const registration = cancellation;
		cancellation = undefined;
		registration?.unsubscribe();
	}

	function error<ErrorT>(e: ErrorT) {
		if (closed) throw e;
		if (terminating) return;
		terminating = true;
		if (!observer.error) return finish({ error: e });
		try {
			observer.error(e);
		} catch (error) {
			return finish({ error });
		}
		unsubscribe();
	}

	function unsubscribe() {
		finish();
	}

	function finish(failure?: { error: unknown }) {
		if (!closed) {
			closed = true;
			try {
				releaseCancellation();
			} catch (error) {
				failure ??= { error };
			}
			try {
				result.signal.next();
			} catch (error) {
				failure ??= { error };
			}
		}
		if (failure) throw failure.error;
	}

	try {
		subscribe?.(result);
	} catch (e) {
		error(e);
	}

	return result;
}

/**
 * Used to stitch together functional operators into a chain.
 */
export function pipe<T, A, B>(
	a: Operator<T, A>,
	b: Operator<A, B>,
): Operator<T, B>;
export function pipe<T, A, B, C>(
	a: Operator<T, A>,
	b: Operator<A, B>,
	c: Operator<B, C>,
): Operator<T, C>;
export function pipe<T, A, B, C, D>(
	a: Operator<T, A>,
	b: Operator<A, B>,
	c: Operator<B, C>,
	d: Operator<C, D>,
): Operator<T, D>;
export function pipe<T, A, B, C, D, E>(
	a: Operator<T, A>,
	b: Operator<A, B>,
	c: Operator<B, C>,
	d: Operator<C, D>,
	e: Operator<D, E>,
): Operator<T, E>;
export function pipe(...operators: Operator<unknown>[]): Operator<unknown> {
	return (source: Observable<unknown>) =>
		operators.reduce((prev, fn) => fn(prev), source);
}

/*eslint @typescript-eslint/no-unsafe-declaration-merging:off */

/**
 * A representation of any set of values over any amount of time.
 */
export class Observable<T, P = 'none' | 'emit1'> {
	constructor(protected __subscribe: SubscribeFunction<T>) {}

	/**
	 * The `then` method allows an Observable to act like a Promise.
	 * It converts the Observable's emissions into a Promise that resolves on completion.
	 */
	then<E, R>(
		resolve: (val: P extends 'emit1' ? T : T | undefined) => R,
		reject?: (e: E) => R,
	): Promise<R> {
		return toPromise(this).then(resolve, reject);
	}

	pipe<A>(a: Operator<T, A>): Observable<A>;
	pipe<A, B>(a: Operator<T, A>, b: Operator<A, B>): Observable<B>;
	pipe<A, B, C>(
		a: Operator<T, A>,
		b: Operator<A, B>,
		c: Operator<B, C>,
	): Observable<C>;
	pipe<A, B, C, D>(
		a: Operator<T, A>,
		b: Operator<A, B>,
		c: Operator<B, C>,
		d: Operator<C, D>,
	): Observable<D>;
	pipe<A, B, C, D, E>(
		a: Operator<T, A>,
		b: Operator<A, B>,
		c: Operator<B, C>,
		d: Operator<C, D>,
		e: Operator<D, E>,
	): Observable<E>;

	/**
	 * Used to stitch together functional operators into a chain.
	 */
	pipe(
		...extra: [Operator<T, unknown>, ...Operator<unknown, unknown>[]]
	): Observable<unknown> {
		return extra.reduce(
			// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
			(prev, fn) => fn(prev as Observable<T>),
			// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
			this as Observable<unknown>,
		);
	}

	/**
	 * Invokes an execution of an Observable and registers Observer handlers for notifications it will emit.
	 */
	subscribe(next?: NextObserver<T>): Subscription {
		const observer = !next || typeof next === 'function' ? { next } : next;
		return Subscriber<T>(observer, this.__subscribe);
	}
}

function notifyError<T, E>(
	observers: Set<Subscriber<T>>,
	value: E,
	rethrow: 'first' | 'last',
) {
	let failure: { error: unknown } | undefined;
	for (const subscriber of Array.from(observers)) {
		if (subscriber.closed) continue;
		try {
			subscriber.error(value);
		} catch (error) {
			if (!failure || rethrow === 'last') failure = { error };
		}
	}
	if (failure) throw failure.error;
}

/**
 * A Subject is an Observable that allows values to be
 * multicasted to many Observers.
 */
export class Subject<T, ErrorT = unknown> extends Observable<T> {
	closed = false;
	signal = new Signal();

	protected observers = new Set<Subscriber<T>>();

	constructor() {
		super((subscriber: Subscriber<T>) => {
			this.onSubscribe(subscriber);
		});
	}

	/**
	 * Emits a new value to all active subscribers if the Subject is not in a closed state.
	 * - Iterates over the list of current subscribers and calls their `next` method with the provided value.
	 * - Inactive or closed subscribers are skipped.
	 * - This ensures only active subscribers receive new emissions.
	 */
	next(a: T): void {
		if (this.closed) return;
		let failure: { error: unknown } | undefined;
		for (const s of Array.from(this.observers)) {
			if (s.closed) continue;
			try {
				s.next(a);
			} catch (error) {
				failure ??= { error };
			}
		}
		if (failure) throw failure.error;
	}

	/*
	 * This method emits an error notification to all active subscribers and sets the Subject's
	 * closed state to `true`, preventing any further emissions.
	 */
	error(e: ErrorT): void {
		if (!this.closed) {
			this.closed = true;
			notifyError(this.observers, e, 'last');
		}
	}

	/*
	 * `complete` method sends a final completion notification to all active subscribers
	 * and marks the Subject as closed.
	 */
	complete(): void {
		if (this.closed) return;
		this.closed = true;
		let failure: { error: unknown } | undefined;
		for (const s of Array.from(this.observers)) {
			try {
				s.complete();
			} catch (error) {
				failure ??= { error };
			}
		}
		this.observers.clear();
		if (failure) throw failure.error;
	}

	protected onSubscribe(subscriber: Subscriber<T>): void {
		if (this.closed) subscriber.complete();
		else {
			this.observers.add(subscriber);
			subscriber.signal.subscribe(() =>
				this.observers.delete(subscriber),
			);
		}
	}
}

/**
 * A specialized `Observable` that emits only once to its subscribers.
 *
 * - Subscribers are notified when the signal is triggered via the `next` method.
 * - Once triggered, it completes all current and future subscribers immediately.
 * - Subscriptions to this signal will only emit once if the signal is already closed.
 *
 */
export class Signal extends Observable<void> {
	closed = false;
	protected observers = new Set<Subscriber<void>>();
	#detach?: () => void;

	constructor() {
		super((subscriber: Subscriber<void>) => {
			if (subscriber.closed) return;
			if (this.closed) {
				subscriber.next();
				subscriber.complete();
			} else {
				this.observers.add(subscriber);
				subscriber.signal.#detach = () =>
					this.observers.delete(subscriber);
			}
		});
	}

	next(): void {
		if (this.closed) return;
		this.closed = true;
		this.#detach?.();
		this.#detach = undefined;
		let failure: { error: unknown } | undefined;
		for (const s of Array.from(this.observers)) {
			if (s.closed) continue;
			try {
				s.next();
				s.complete();
			} catch (error) {
				failure ??= { error };
			}
		}
		this.observers.clear();
		if (failure) throw failure.error;
	}
}

/**
 * A subject that guarantees all subscribers receive the same values in the order they were emitted.
 */
export class OrderedSubject<T> extends Subject<T> {
	private queue: T[] = [];
	private emitting = false;
	#terminal?: () => void;

	complete() {
		if (this.emitting) this.#terminal ??= () => super.complete();
		else super.complete();
	}

	error(error: Parameters<ErrorFunction>[0]) {
		if (!this.emitting) return super.error(error);
		this.#terminal ??= () => {
			this.closed = true;
			notifyError(this.observers, error, 'first');
		};
	}

	next(a: T) {
		if (this.closed || this.#terminal) return;
		if (this.emitting) {
			this.queue.push(a);
			return;
		}

		this.emitting = true;
		try {
			let failure = this.#emit(a);
			while (this.queue.length)
				for (const value of this.queue.splice(0)) {
					const result = this.#emit(value);
					failure ??= result;
				}
			try {
				this.#finish();
			} catch (error) {
				failure ??= { error };
			}
			if (failure) throw failure.error;
		} finally {
			this.emitting = false;
			this.#terminal = undefined;
		}
	}

	#finish() {
		this.#terminal?.();
	}

	#emit(value: T) {
		try {
			super.next(value);
		} catch (error) {
			return { error };
		}
	}
}

/**
 * A variant of Subject that requires an initial value and emits its current value whenever it is subscribed to.
 * @see be
 */
export class BehaviorSubject<T> extends Subject<T> {
	constructor(private currentValue: T) {
		super();
	}

	get value() {
		return this.currentValue;
	}

	next(val: T) {
		if (this.closed) return;
		this.currentValue = val;
		super.next(val);
	}

	protected onSubscribe(subscription: Subscriber<T>) {
		const result = super.onSubscribe(subscription);
		if (!this.closed) subscription.next(this.currentValue);
		return result;
	}
}

type ReplayCursor<T> = { index: number; pending?: T[] };

/**
 * A variant of Subject that "replays" or emits old values to new subscribers.
 * It buffers a set number of values and will emit those values immediately to any
 * new subscribers in addition to emitting new values to existing subscribers.
 */
export class ReplaySubject<T, ErrorT = unknown> extends Subject<T, ErrorT> {
	private buffer: T[] = [];
	private head = 0;
	private replays?: ReplayCursor<T>[];
	private lastError: ErrorT | typeof Undefined = Undefined;

	constructor(public readonly bufferSize: number = Infinity) {
		super();
		if (
			bufferSize !== Infinity &&
			(!Number.isInteger(bufferSize) || bufferSize < 0)
		)
			throw new RangeError(
				'Replay capacity must be a nonnegative integer or Infinity'
			);
	}

	error(val: ErrorT) {
		if (this.closed) return;
		this.lastError = val;
		super.error(val);
	}

	next(val: T) {
		if (this.closed) return;
		if (this.bufferSize === 0) return super.next(val);
		if (this.replays?.length)
			for (const replay of this.replays) {
				if (!replay.pending) {
					replay.pending = [];
					for (let i = replay.index; i < this.buffer.length; i++)
						replay.pending.push(this.#buffered(i));
				}
				replay.pending.push(val);
			}
		if (this.buffer.length === this.bufferSize) {
			this.buffer[this.head] = val;
			if (++this.head === this.bufferSize) this.head = 0;
		} else this.buffer.push(val);
		return super.next(val);
	}

	protected onSubscribe(subscriber: Subscriber<T>) {
		if (!this.buffer.length) {
			if (subscriber.closed) return;
			if (!this.closed) return super.onSubscribe(subscriber);
		}

		const bounded = !this.closed && this.bufferSize !== Infinity;
		const replay: ReplayCursor<T> = { index: 0 };
		if (bounded) (this.replays ??= []).push(replay);
		try {
			while (replay.index < this.buffer.length) {
				subscriber.next(this.#buffered(replay.index++));
				if (subscriber.closed) return;
				if (replay.pending) break;
			}
			if (replay.pending)
				for (const value of replay.pending) {
					subscriber.next(value);
					if (subscriber.closed) return;
				}
		} finally {
			if (bounded) this.replays?.pop();
		}
		if (this.lastError !== Undefined)
			subscriber.error(storedValue<ErrorT>(this.lastError));
		else if (this.closed) subscriber.complete();
		else super.onSubscribe(subscriber);
	}

	#buffered(index: number): T;
	#buffered(index: number) {
		return this.buffer[(this.head + index) % this.buffer.length];
	}
}

/**
 * A Reference is a behavior subject that does not require an initial value.
 */
export class Reference<T> extends Subject<T> {
	protected $value: T | typeof Undefined = Undefined;

	get hasValue() {
		return this.$value !== Undefined;
	}

	get value(): T {
		if (this.$value === Undefined)
			throw new Error('Reference not initialized');
		return storedValue<T>(this.$value);
	}

	next(val: T) {
		if (this.closed) return;
		this.$value = val;
		return super.next(val);
	}

	protected onSubscribe(subscription: Subscriber<T>) {
		super.onSubscribe(subscription);
		if (!this.closed && this.$value !== Undefined)
			subscription.next(storedValue<T>(this.$value));
	}
}

export class EmptyError extends Error {
	message = 'No elements in sequence';
}

/**
 * Creates an output Observable which sequentially emits all values from given Observable and then moves on to the next.
 */
export function concat<R extends Observable<unknown>[]>(
	...observables: R
): CombineResult<R>;
export function concat(...observables: Observable<unknown>[]) {
	return new Observable<unknown>(subscriber => {
		let index = 0;
		let innerSignal: Signal | undefined;
		let advancing = false;

		function onComplete() {
			if (advancing) return innerSignal?.next();
			try {
				innerSignal?.next();
			} catch (error) {
				return advance(true, { error });
			}
			advance(true);
		}

		function advance(resumed = false, failure?: { error: unknown }) {
			advancing = true;
			try {
				while (!subscriber.closed) {
					const next = observables[index++];
					if (!next) {
						subscriber.complete();
						break;
					}

					innerSignal = new Signal();
					try {
						next.subscribe({
							next: subscriber.next,
							error: subscriber.error,
							complete: onComplete,
							signal: innerSignal,
						});
					} catch (error) {
						if (!resumed || !innerSignal.closed) throw error;
						failure ??= { error };
					}
					if (!innerSignal.closed) break;
				}
			} catch (error) {
				failure ??= { error };
			} finally {
				advancing = false;
			}
			if (failure) throw failure.error;
		}

		subscriber.signal.subscribe(() => innerSignal?.next());
		advance();
	});
}

/**
 * Creates an Observable that, on subscribe, calls an Observable factory to make an Observable for each new Observer.
 */
export function defer<T>(fn: () => Subscribable<T>) {
	return new Observable<T>(subs => registerTeardown(subs, fn().subscribe(subs)));
}

function registerTeardown<T>(subs: Subscriber<T>, subscription: Subscription) {
	subs.signal.subscribe(() => subscription.unsubscribe());
}

const ignoreRejection = () => undefined;

function handleNativeRejection(input: object | string) {
	try {
		return Boolean(Promise.prototype.then.call(input, undefined, ignoreRejection));
	} catch {
		return false;
	}
}

function handlePromiseRejection(input: object | string): input is Promise<unknown> {
	const local = input instanceof Promise;
	if (!local && (typeof input !== 'object' || !('then' in input) || !('catch' in input)))
		return false;
	if (handleNativeRejection(input)) return true;
	if (!local) return false;
	input.catch(ignoreRejection);
	return true;
}

export function fromPromise<T>(input: Promise<T>): Observable<T> {
	if (!handleNativeRejection(input)) input.catch(ignoreRejection);
	return promiseObservable(input);
}

function promiseObservable<T>(input: Promise<T>): Observable<T> {
	return new Observable<T>(subs => {
		input.then(
			result => {
				if (!subs.closed) subs.next(result);
				subs.complete();
			},
			err => {
				if (!subs.closed) subs.error(err);
			},
		);
	});
}

export function fromAsync<T>(input: () => Promise<T>): Observable<T> {
	return defer(() => fromPromise(input()));
}

export function fromIterable<T>(input: Iterable<T>): Observable<T> {
	return new Observable<T>(subs => emitIterable(input, subs));
}

function emitIterable<T>(input: Iterable<T>, subs: Subscriber<T>) {
	for (const item of input) {
		subs.next(item);
		if (subs.closed) return;
	}
	subs.complete();
}

function* indexedValues<T extends ArrayLike<unknown>>(input: T, length: number): Generator<T[number]> {
	for (let i = 0; i < Math.min(Math.floor(length), Number.MAX_SAFE_INTEGER); i++) {
		yield input[i];
		length = input.length;
	}
}

/**
 * Creates an Observable from an Array, an array-like object, a Promise, an iterable object, or an Observable-like object.
 */
export function from<T>(input: ObservableInput<T> | ArrayLike<T> | Subscribable<T>): Observable<T> {
	if (input instanceof Observable) return input;
	if (handlePromiseRejection(input)) return promiseObservable(input);
	if (typeof input === 'string') return fromIterable(input);
	const source: Partial<Iterable<T> & Subscribable<T> & { length: number }> = input;
	return new Observable<T>(subs => {
		const iterator = source[Symbol.iterator];
		if (typeof iterator === 'function')
			return emitIterable({ [Symbol.iterator]: () => iterator.call(input) }, subs);
		const callable = typeof input === 'function';
		const method = callable ? source.subscribe : undefined;
		if (typeof method !== 'function' && 'length' in input) {
			const length = input.length;
			if (typeof length === 'number')
				return emitIterable(indexedValues(input, length), subs);
		}
		const subscribe = callable ? method : source.subscribe;
		if (typeof subscribe === 'function')
			return registerTeardown(subs, subscribe.call(input, subs));
		throw new TypeError('input is not iterable');
	});
}

/**
 * Converts the arguments to an observable sequence.
 */
export function of<T>(...values: T[]): Observable<T> {
	return fromIterable(values);
}

function observablePromise<T, P>(observable: Observable<T, P>) {
	return new Promise<T | typeof Undefined>((resolve, reject) => {
		let value: typeof Undefined | T = Undefined;
		observable.subscribe({
			next: (val: T) => (value = val),
			error: reject,
			complete: () => resolve(value),
		});
	});
}

/**
 * Generates a promise from an observable, the promise will resolve when the observable completes.
 */
export function toPromise<T, P>(
	observable: Observable<T, P>,
): Promise<P extends 'emit1' ? T : T | undefined>;
export function toPromise<T, P>(observable: Observable<T, P>) {
	return observablePromise(observable).then(value =>
		value === Undefined ? undefined : storedValue<T>(value),
	);
}

export async function firstValueFrom<T>(observable: Observable<T>) {
	return observablePromise(observable.first()).then(value =>
		storedValue<T>(value),
	);
}

export function operatorNext<T, T2 = T>(
	fn: (subs: Subscriber<T2>) => NextFunction<T>,
	unsubscribe?: () => void,
) {
	return operator<T, T2>(subs => ({ next: fn(subs), unsubscribe }));
}

export function operator<T, T2 = T>(
	fn: (
		subs: Subscriber<T2>,
		source: Observable<T>,
	) => Observer<T> & {
		unsubscribe?: () => void;
	},
): Operator<T, T2> {
	return (source: Observable<T>) =>
		new Observable<T2>(subscriber => {
			const next = fn(subscriber, source);
			if (next.unsubscribe)
				subscriber.signal.subscribe(() => next.unsubscribe?.());
			if (!next.error) next.error = subscriber.error;
			if (!next.complete) next.complete = subscriber.complete;
			next.signal = subscriber.signal;

			source.subscribe(next);
		});
}

/**
 * Applies a given project function to each value emitted by the source Observable, and emits the resulting values as an Observable.
 */
export function map<T, T2>(mapFn: (val: T) => T2) {
	return operatorNext<T, T2>(
		subscriber => (val: T) => subscriber.next(mapFn(val)),
	);
}

/*
 * Emits a mapped value only if it differs from the previous one.
 * This operator optimizes emission by preventing duplicate consecutive values,
 *   reducing unnecessary updates to downstream subscribers.
 */
export function select<T, T2>(mapFn: (val: T) => T2) {
	return operatorNext<T, T2>(subscriber => {
		let lastValue: T2 | typeof Undefined = Undefined;
		return (val: T) => {
			const result = mapFn(val);
			if (result !== lastValue) {
				lastValue = result;
				subscriber.next(result);
			}
		};
	});
}

/**
 * Applies an accumulator function over the source Observable, and returns the accumulated result when the source completes, given an optional seed value.
 */
export function reduce<T, T2>(
	reduceFn: (acc: T2, val: T, i: number) => T2,
	seed: T2,
) {
	return operator<T, T2>(subscriber => {
		let acc = seed;
		let i = 0;
		let reducing = false;
		let completed = false;
		let pending: T[] | undefined;

		function finish() {
			subscriber.next(acc);
			subscriber.complete();
		}

		return {
			next(val: T) {
				if (reducing) {
					(pending ??= []).push(val);
					return;
				}

				reducing = true;
				try {
					acc = reduceFn(acc, val, i++);
					while (pending) {
						const batch = pending;
						pending = undefined;
						for (const value of batch) {
							if (subscriber.closed) return;
							acc = reduceFn(acc, value, i++);
						}
					}
				} catch (error) {
					if (!completed) throw error;
					return subscriber.error(error);
				} finally {
					reducing = false;
					pending = undefined;
				}
				if (completed && !subscriber.closed) finish();
			},
			complete() {
				if (reducing) completed = true;
				else finish();
			},
		};
	});
}

/**
 * `debounceFunction` is a utility that delays the execution of a given function (`fn`) until after
 * a specified period of time (`delay`) has elapsed since the last time it was invoked. If the function
 * is retriggered before the delay period ends, the previous invocation is canceled and the timer restarts.
 *
 * - This is helpful to limit the execution of a frequently invoked function, such as when handling events
 *   like window resize, user input, or API calls to avoid excessive execution.
 *
 * The returned function has a `cancel` method that can be called to manually clear any pending debounce timer.
 */
export function debounceFunction<This, Args extends unknown[]>(
	fn: (this: This, ...args: Args) => unknown,
	delay?: number,
) {
	let to: number;
	function debounced(this: This, ...args: Args) {
		if (to) clearTimeout(to);
		to = setTimeout(() => fn.apply(this, args), delay);
	}

	debounced.cancel = () => clearTimeout(to);

	return debounced;
}

/**
 * Limits the rate at which values are emitted to the subscriber by ensuring
 * only one emission can occur per specified time interval.
 * Subsequent values emitted within the throttling period are ignored.
 * Clears the timeout on unsubscription to prevent memory leaks.
 */
export function throttleTime<T>(time: number) {
	return operator<T, T>(subscriber => {
		let ready = true;
		let to: number;
		return {
			next(val: T) {
				if (!ready) return;
				ready = false;
				to = setTimeout(() => (ready = true), time);
				subscriber.next(val);
			},
			unsubscribe: () => clearTimeout(to),
		};
	});
}

/**
 * Creates an Observable that periodically emits a notification at the specified interval until it is unsubscribed.
 *
 * - Internally, it uses `setInterval` to manage periodic execution.
 * - The `clearInterval` function is called during unsubscription to stop further emissions and clean up.
 */
export function interval(period: number) {
	if (period < 0) throw new Error('Invalid period');
	return new Observable<void>(subscriber => {
		const to = setInterval(subscriber.next, period);
		subscriber.signal.subscribe(() => clearInterval(to));
	});
}

/*
 * `timer` creates an Observable that emits a single value (`void`) after a specified delay.
 * - The emission occurs via a `setTimeout` call.
 * - After emitting, the Observable completes its sequence, ensuring no further emissions.
 *
 * Use case:
 * This is useful for delaying an action or scheduling one-time events in an Observable-based pipeline.
 * During unsubscription, any pending timeout is cleared to avoid unnecessary task execution.
 */
export function timer(delay: number) {
	return new Observable<void>(subscriber => {
		const to = setTimeout(() => {
			subscriber.next();
			subscriber.complete();
		}, delay);
		subscriber.signal.subscribe(() => clearTimeout(to));
	});
}

/**
 * Emits a value from the source Observable only after a particular time span has passed without another source emission.
 */
export function debounceTime<T>(time: number, useTimer = timer): Operator<T> {
	return switchMap<T, T>(val => useTimer(time).map(() => val));
}

function discardInput(input: ObservableInput<unknown>): undefined {
	handlePromiseRejection(input);
}

/**
 * Projects each source value to an Observable which is merged in the output Observable,
 * emitting values only from the most recently projected Observable.
 */
export function switchMap<T, T2>(
	project: (val: T) => Observable<T2>,
): Operator<T, T2>;
export function switchMap<T, T2>(
	project: (val: T) => Promise<T2>,
): Operator<T, T2>;
export function switchMap<T, T2, T3>(
	project: (val: T) => Observable<T2> | Promise<T3>,
): Operator<T, T2 | T3>;
export function switchMap<T>(project: (val: T) => ObservableInput<unknown>) {
	return (source: Observable<T>) =>
		observable<unknown>(subscriber => {
			let completed = false;
			let active: Signal | undefined;
			const outerSignal = new Signal();

			subscriber.signal.subscribe(() => outerSignal.next());
			subscriber.signal.subscribe(() => active?.next());

			source.subscribe({
				next(val: T) {
					const previous = active;
					const signal = new Signal();
					active = signal;
					let input: ObservableInput<unknown>;
					try {
						previous?.next();
						if (signal.closed) return;
						input = project(val);
					} catch (error) {
						if (!completed) throw error;
						return subscriber.error(error);
					}
					if (active !== signal || subscriber.closed)
						return discardInput(input);

					from(input).subscribe({
						next: subscriber.next,
						error: subscriber.error,
						complete() {
							let failure: { error: unknown } | undefined;
							try {
								signal.next();
							} catch (error) {
								failure = { error };
							}
							if (active === signal) {
								active = undefined;
								if (completed) {
									try {
										subscriber.complete();
									} catch (error) {
										failure ??= { error };
									}
								}
							}
							if (failure) throw failure.error;
						},
						signal,
					});
				},
				error: subscriber.error,
				complete() {
					completed = true;
					if (!active) subscriber.complete();
				},
				signal: outerSignal,
			});
		});
}

/**
 * Projects each source value to an Observable which is merged in the output Observable.
 */
export function mergeMap<T, T2>(project: (val: T) => ObservableInput<T2>) {
	return (source: Observable<T>) =>
		observable<T2>(subscriber => {
			const signal = new Signal();
			const active = new Set([signal]);

			subscriber.signal.subscribe(() => {
				const errors: unknown[] = [];
				for (const current of active) {
					try {
						current.next();
					} catch (error) {
						errors.push(error);
					}
				}
				active.clear();
				if (errors.length === 1) throw errors[0];
				if (errors.length) throw new AggregateError(errors);
			});

			source.subscribe({
				next: (val: T) => {
					if (subscriber.closed) return;
					const inner = new Signal();
					active.add(inner);
					let input: ObservableInput<T2>;
					try {
						input = project(val);
					} catch (error) {
						if (active.has(signal)) throw error;
						return subscriber.error(error);
					}
					if (inner.closed) return discardInput(input);
					from(input).subscribe({
						next: subscriber.next,
						error: subscriber.error,
						complete() {
							active.delete(inner);
							if (!active.size) subscriber.complete();
						},
						signal: inner,
					});
				},
				error: subscriber.error,
				complete() {
					active.delete(signal);
					if (!active.size) subscriber.complete();
				},
				signal,
			});
		});
}

class Fifo<T> {
	private values: (T | undefined)[] = [];
	private head = 0;

	get empty() {
		return this.head === this.values.length;
	}

	push(value: T) {
		this.values.push(value);
	}

	dequeue(): T;
	dequeue() {
		const value = this.values[this.head];
		this.values[this.head++] = undefined;
		return value;
	}

	compact() {
		if (this.empty) {
			this.values.length = 0;
			this.head = 0;
		} else if (this.head >= 64 && this.head * 2 >= this.values.length) {
			this.values = this.values.slice(this.head);
			this.head = 0;
		}
	}
}

export function concatMap<T, T2>(project: (val: T) => ObservableInput<T2>) {
	return operator<T, T2>(subscriber => {
		let innerSignal: Signal | undefined;
		let innerSubscription: Subscription | undefined;
		const queue = new Fifo<T>();
		let completed = false;
		let active = false;
		let draining = false;
		let drainFailure: { error: unknown } | undefined;
		const idle = () => !active && !subscriber.closed;

		const cleanUp = () => {
			try {
				innerSignal?.next();
			} catch (error) {
				drainFailure ??= { error };
			}
			innerSignal = undefined;
			innerSubscription = undefined;
			active = false;
			drain();
		};

		const run = (val: T) => {
			active = true;
			innerSignal = new Signal();
			let input: ObservableInput<T2>;
			try {
				input = project(val);
			} catch (error) {
				subscriber.error(error);
				return;
			}
			if (subscriber.closed) return discardInput(input);
			return from(input).subscribe({
				next: subscriber.next,
				error: subscriber.error,
				complete: cleanUp,
				signal: innerSignal,
			});
		};

		const drain = (fromNext = false) => {
			if (draining) return;
			draining = true;
			try {
				while (!queue.empty && idle()) {
					try {
						const subscription = run(queue.dequeue());
						if (active) innerSubscription = subscription;
					} catch (error) {
						if (fromNext || active) throw error;
						drainFailure ??= { error };
					}
				}
				if (completed && idle()) subscriber.complete();
			} catch (error) {
				if (fromNext && !subscriber.closed) throw error;
				drainFailure ??= { error };
			} finally {
				queue.compact();
				draining = false;
			}
			if (!fromNext || subscriber.closed) reportFailure();
		};

		const reportFailure = () => {
			if (drainFailure) {
				const { error } = drainFailure;
				drainFailure = undefined;
				throw error;
			}
		};

		subscriber.signal.subscribe(() => {
			if (!draining) reportFailure();
		});
		subscriber.signal.subscribe(() => innerSignal?.next());

		return {
			next(val: T) {
				queue.push(val);
				if (!active) drain(true);
			},
			complete() {
				completed = true;
				if (!active) drain();
			},
			unsubscribe: () => innerSubscription?.unsubscribe(),
		};
	});
}

/**
 * Projects each source value to an Observable which is merged in the output Observable
 * only if the previous projected Observable has completed.
 */
export function exhaustMap<T, T2>(project: (value: T) => ObservableInput<T2>) {
	return operator<T, T2>(subscriber => {
		let active: Signal | undefined;
		let listening = false;
		let sourceCompleted = false;
		return {
			next(val: T) {
				if (active) return;
				const signal = new Signal();
				active = signal;
				if (!listening) {
					listening = true;
					subscriber.signal.subscribe(() => {
						const current = active;
						active = undefined;
						current?.next();
					});
				}
				let input: ObservableInput<T2>;
				try {
					input = project(val);
				} catch (error) {
					if (!sourceCompleted) throw error;
					return subscriber.error(error);
				}
				if (subscriber.closed) return discardInput(input);
				from(input).subscribe({
					next: subscriber.next,
					error: subscriber.error,
					complete() {
						active = undefined;
						if (sourceCompleted) subscriber.complete();
					},
					signal,
				});
			},
			complete() {
				sourceCompleted = true;
				if (!active) subscriber.complete();
			},
		};
	});
}

/**
 * Filter items emitted by the source Observable.
 *
 * @see distinctUntilChanged
 */
export function filter<T>(fn: (val: T) => boolean): Operator<T, T> {
	return operatorNext((subscriber: Subscriber<T>) => (val: T) => {
		if (fn(val)) subscriber.next(val);
	});
}

/**
 * Emits only the first count values emitted by the source Observable.
 */
export function take<T>(howMany: number): Operator<T, T> {
	if (howMany === 0) return () => EMPTY;
	return limitValues<T>(howMany, false);
}

function limitValues<T>(count: number, requireValue: boolean): Operator<T> {
	return operator<T>(subs => {
		let remaining = count;
		let done = false;
		return {
			next(value) {
				if (done) return;
				const emit = remaining-- > 0;
				done = remaining <= 0;
				if (emit) subs.next(value);
				if (done) subs.complete();
			},
			error(error) {
				if (!done) subs.error(error);
			},
			complete() {
				if (done) return;
				if (requireValue) subs.error(new EmptyError());
				else subs.complete();
			},
		};
	});
}

/**
 * Emits values while fn result is truthy.
 */
export function takeWhile<T>(fn: (val: T) => boolean) {
	return operatorNext((subs: Subscriber<T>) => (val: T) => {
		if (!subs.closed && fn(val)) subs.next(val);
		else subs.complete();
	});
}

/**
 * Emits only the first value emitted by the source Observable.
 * Delivers an EmptyError to the Observer's error callback if the Observable completes before any next notification was sent
 */
export function first<T>() {
	return limitValues<T>(1, true);
}

/**
 * Perform a side effect for every emission on the source Observable,
 * but return an Observable that is identical to the source.
 */
export function tap<T>(fn: (val: T) => void): Operator<T, T> {
	return operatorNext<T, T>((subscriber: Subscriber<T>) => (val: T) => {
		fn(val);
		subscriber.next(val);
	});
}

/**
 * Catches errors on the observable.
 *
 * @param selector A function that takes as arguments the error `err`,  and `source`, which
 *  is the source observable. The observable
 *  returned will be used to continue the observable chain.
 *
 */
export function catchError<T, O>(
	selector: (err: unknown, source: Observable<T>) => Observable<O>,
): Operator<T, T | O> {
	return operator<T, T | O>((subscriber, source) => {
		let signal: Signal | undefined;
		let retrying = false;
		let retryPending = false;

		function retry() {
			retryPending = true;
			if (retrying) return;
			retrying = true;
			try {
				while (retryPending && !subscriber.closed) {
					retryPending = false;
					signal?.next();
					if (subscriber.signal.closed) return;
					signal = new Signal();
					source.subscribe({ ...observer, signal });
				}
			} finally {
				retrying = false;
			}
		}

		const observer = {
			next: subscriber.next,
			error<ErrorT>(err: ErrorT) {
				try {
					if (subscriber.closed) return;
					const result = selector(err, source);
					if (subscriber.signal.closed) return;
					if (!Object.is(result, source)) {
						result.subscribe(subscriber);
						return;
					}
					retry();
				} catch (err2) {
					subscriber.error(err2);
				}
			},
			unsubscribe: () => signal?.next(),
		};
		return observer;
	});
}

/**
 * Returns an Observable that emits all items emitted by the source Observable
 * that are distinct by comparison from the previous item.
 */
export function distinctUntilChanged<T>(): Operator<T, T> {
	return operatorNext((subscriber: Subscriber<T>) => {
		let lastValue: T | typeof Undefined = Undefined;
		return (val: T) => {
			if (val !== lastValue) {
				lastValue = val;
				subscriber.next(val);
			}
		};
	});
}

function connectSharedSource<T>(source: Observable<T>, subject: Subject<T>) {
	source.subscribe({
		signal: subject.signal,
		next(value) {
			try {
				subject.next(value);
			} catch (error) {
				setTimeout(() => {
					throw error;
				});
			}
		},
		error: error => subject.error(error),
		complete: () => subject.complete(),
	});
}

/**
 * The `shareLatest` operator multicasts the latest value from the source Observable to all current and future subscribers.
 * - It uses a `ReplaySubject` with a buffer size of 1 to cache and share the latest emission.
 * - The source Observable is subscribed to only once, and its latest emitted value is replayed to any new subscribers.
 * - This is useful when you want all subscribers to receive the most recent value without resubscribing to the source.
 */
export function shareLatest<T>(): Operator<T, T> {
	return (source: Observable<T>) => {
		const subject = new ReplaySubject<T>(1);
		let ready = false;
		return observable<T>(subs => {
			subject.subscribe(subs);
			if (!ready) {
				ready = true;
				connectSharedSource(source, subject);
			}
		});
	};
}

export function shareReplay<T>(bufferSize?: number): Operator<T, T> {
	return (source: Observable<T>) => {
		const subject = new ReplaySubject<T>(bufferSize);
		let refCount = 0;
		let connected = false;
		return observable<T>(subs => {
			const first = refCount++ === 0;
			subs.signal.subscribe(() => {
				if (--refCount === 0) {
					connected = false;
					subject.signal.next();
				}
			});
			let replayFailure: { error: unknown } | undefined;
			try {
				subject.subscribe(subs);
			} catch (error) {
				replayFailure = { error };
			}
			if (first && refCount && !connected && !subject.closed) {
				connected = true;
				if (subject.signal.closed) subject.signal = new Signal();
				try {
					connectSharedSource(source, subject);
				} catch (error) {
					if (!replayFailure) throw error;
				}
			}
			if (replayFailure) throw replayFailure.error;
		});
	};
}

/**
 * The `share` operator enables multiple subscribers to share a single subscription to the provided Observable.
 */
export function share<T>(): Operator<T, T> {
	return (source: Observable<T>) => {
		let current: { subject: Subject<T>; count: number } | undefined;

		return observable<T>(subs => {
			if (!current || current.subject.closed)
				current = { subject: new Subject<T>(), count: 0 };

			const connection = current;
			const first = connection.count++ === 0;
			subs.signal.subscribe(() => {
				if (--connection.count === 0) {
					if (current === connection) current = undefined;
					connection.subject.signal.next();
				}
			});
			connection.subject.subscribe(subs);
			if (first) connectSharedSource(source, connection.subject);
		});
	};
}

/**
 * Returns an observable that shares a single subscription to the underlying sequence containing only the last notification.
 */
export function publishLast<T>(): Operator<T, T> {
	return (source: Observable<T>) => {
		const subject = new Subject<T>();
		let refCount = 0;
		let lastValue: T | typeof Undefined = Undefined;
		let ready = false;
		let failure: { error: unknown } | undefined;

		return observable<T>(subs => {
			if (failure) return subs.error(failure.error);
			if (ready) {
				if (lastValue !== Undefined) subs.next(lastValue);
				return subs.complete();
			}

			refCount++;
			subs.signal.subscribe(() => {
				if (--refCount === 0) {
					if (!ready) lastValue = Undefined;
					subject.signal.next();
				}
			});
			subject.subscribe(subs);
			if (refCount !== 1 || subs.closed) return;
			if (subject.signal.closed) subject.signal = new Signal();
			source.subscribe({
				next: val => {
					lastValue = val;
				},
				error(error) {
					failure = { error };
					subject.error(error);
				},
				complete() {
					ready = true;
					let deliveryFailure: { error: unknown } | undefined;
					try {
						if (lastValue !== Undefined) subject.next(lastValue);
					} catch (error) {
						deliveryFailure = { error };
					}
					try {
						subject.complete();
					} catch (error) {
						deliveryFailure ??= { error };
					}
					if (deliveryFailure) throw deliveryFailure.error;
				},
				signal: subject.signal,
			});
		});
	};
}

/**
 * Creates an output Observable which concurrently emits all values from every given input Observable.
 */
export function merge<R extends Observable<unknown>[]>(
	...observables: R
): CombineResult<R>;
export function merge(...observables: Observable<unknown>[]) {
	if (observables.length === 0) return EMPTY;
	if (observables.length === 1) return observables[0];

	return new Observable<unknown>(subs => {
		let refCount = observables.length;
		for (const o of observables)
			if (!subs.closed)
				o.subscribe({
					next: subs.next,
					error: subs.error,
					complete() {
						if (refCount-- === 1) subs.complete();
					},
					signal: subs.signal,
				});
	});
}

/**
 * Combines multiple Observables to create an Observable whose values are calculated from the values, in order, of each of its input Observables.
 */
export function zip<T extends Observable<unknown>[]>(
	...observables: T
): Observable<PickObservable<T>>;
export function zip(...observables: Observable<unknown>[]) {
	return observables.length === 0
		? EMPTY
		: new Observable<unknown>(subs => {
				const buffer = observables.map(source => ({
					source,
					queue: new Fifo<unknown>(),
					completed: false,
				}));
				let ready = 0;
				let exhausted = false;

				function dequeue(bucket: (typeof buffer)[number]) {
					const { queue } = bucket;
					const value = queue.dequeue();
					queue.compact();
					if (queue.empty) {
						ready--;
						if (bucket.completed) exhausted = true;
					}
					return value;
				}

				function emit() {
					subs.next(buffer.map(dequeue));
					if (exhausted) subs.complete();
				}

				for (const bucket of buffer) {
					if (subs.closed) break;
					bucket.source.subscribe({
						next(val) {
							if (exhausted) return subs.complete();
							if (bucket.queue.empty) ready++;
							bucket.queue.push(val);
							if (ready === buffer.length) emit();
						},
						error: subs.error,
						complete() {
							bucket.completed = true;
							if (exhausted || bucket.queue.empty)
								subs.complete();
						},
						signal: subs.signal,
					});
				}
			});
}

/**
 * Combines multiple Observables to create an Observable whose values are calculated from the
 * latest values of each of its input Observables.
 */
export function combineLatest<T extends Observable<unknown>[]>(
	...observables: T
): Observable<PickObservable<T>>;
export function combineLatest(...observables: Observable<unknown>[]) {
	return observables.length === 0
		? EMPTY
		: new Observable<unknown>(subs => {
				let len = observables.length;
				const initialLen = len;
				let emittedCount = 0;
				let ready = false;
				const emitted: boolean[] = new Array(len);
				const last = new Array(len);

				for (const [id, o] of observables.entries()) {
					if (subs.closed) break;
					o.subscribe({
						next(val) {
							last[id] = val;
							if (!emitted[id]) {
								emitted[id] = true;
								if (++emittedCount >= initialLen) ready = true;
							}
							if (ready) subs.next(last.slice(0));
						},
						error: subs.error,
						complete() {
							if (--len <= 0) subs.complete();
						},
						signal: subs.signal,
					});
				}
			});
}

/**
 * Returns an Observable that mirrors the source Observable, but will call a
 * specified function when the source terminates on complete or error.
 */
export function finalize<T>(unsubscribe: () => void): Operator<T, T> {
	return operator<T, T>((subscriber: Subscriber<T>) => ({
		next: subscriber.next,
		unsubscribe,
	}));
}

export function ignoreElements() {
	return operator<unknown, never>(() => ({
		next() {},
	}));
}

/**
 * Creates an Observable that emits no items to the Observer and immediately emits an error notification.
 */
export function throwError<ErrorT>(error: ErrorT) {
	return new Observable<never>(subs => {
		subs.error(error);
	});
}

/**
 * An observable that completes on subscription.
 */
export const EMPTY = new Observable<never>(subs => {
	subs.complete();
});

/**
 * Creates a new Behavior Subject.
 */
export function be<T>(initialValue: T) {
	return new BehaviorSubject(initialValue);
}

/**
 * Creates a new Observable
 */
export function observable<T>(subscribe: SubscribeFunction<T>) {
	return new Observable<T>(subscribe);
}

/**
 * Creates a new Subject
 */
export function subject<T>() {
	return new Subject<T>();
}

/**
 * Creates a new Reference object. A reference is a Behavior Subject that does not require an initial value.
 */
export function ref<T>() {
	return new Reference<T>();
}

export const operators = {
	catchError,
	concatMap,
	debounceTime,
	distinctUntilChanged,
	exhaustMap,
	filter,
	finalize,
	first,
	ignoreElements,
	map,
	mergeMap,
	publishLast,
	reduce,
	select,
	share,
	shareLatest,
	switchMap,
	take,
	takeWhile,
	tap,
	throttleTime,
} as const;

for (const p in operators) {
	// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
	Observable.prototype[p as keyof typeof operators] = function (
		this: Observable<unknown>,
		...args: unknown[]
	) {
		/* eslint-disable-next-line @typescript-eslint/consistent-type-assertions, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access */
		return this.pipe((operators as any)[p](...args));
		/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
	} as any;
}

export interface Observable<T> {
	catchError<T2>(
		selector: (err: unknown, source: Observable<T>) => Observable<T2>,
	): Observable<T | T2>;
	concatMap<T2>(project: (val: T) => ObservableInput<T2>): Observable<T2>;
	debounceTime(
		time?: number,
		timer?: (delay: number) => Observable<void>,
	): Observable<T>;
	distinctUntilChanged(): Observable<T>;
	exhaustMap<T2>(project: (value: T) => ObservableInput<T2>): Observable<T2>;
	filter<T2 = T>(fn: (val: T) => boolean): Observable<T2>;
	finalize(fn: () => void): Observable<T>;
	first(): Observable<T, 'emit1'>;
	map<T2>(mapFn: (val: T) => T2): Observable<T2>;
	mergeMap<T2>(project: (val: T) => ObservableInput<T2>): Observable<T2>;
	publishLast(): Observable<T>;
	reduce<T2>(
		reduceFn: (acc: T2, val: T, i: number) => T2,
		seed: T2,
	): Observable<T2>;
	share(): Observable<T>;
	shareLatest(): Observable<T>;
	switchMap<T2>(project: (val: T) => Observable<T2>): Observable<T2>;
	switchMap<T2>(project: (val: T) => Promise<T2>): Observable<T2>;
	switchMap<T2, T3>(
		project: (val: T) => Observable<T2> | Promise<T3>,
	): Observable<T2 | T3>;
	//switchMap<T2>(project: (val: T) => ObservableInput<T2>): Observable<T2>;
	take(howMany: number): Observable<T>;
	takeWhile(fn: (val: T) => boolean): Observable<T>;
	tap(tapFn: (val: T) => void): Observable<T>;
	ignoreElements(): Observable<never>;
	throttleTime(number: number): Observable<T>;
	select<T2>(mapFn: (val: T) => T2): Observable<T2>;
}

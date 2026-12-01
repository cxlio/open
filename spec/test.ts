import { spec, type Result, type RunnerCommand, type TestApi } from './index.js';
import { ref } from '@cxl/rx';

declare global {
	var __cxlRunner: ((command: RunnerCommand) => Promise<Result> | Result) | undefined;
}

function throwCallbackError(error: Error): never {
	throw error;
}

const suite = spec('spec', s => {
	const runner = globalThis.__cxlRunner;

	s.test('should load', a => {
		a.ok(spec);
	});

	s.test('equal accepts unknown values', a => {
		const value: unknown = 'value';
		a.equal(value, 'value');
		a.equalValues(value, 'value');
	});

	s.test('deep equality rejects inherited property matches', async a => {
		const assertions = spec('deep equality', s => {
			s.test('own property', a => {
				const actual: Record<string, string> = { toString: 'own' };
				const expected: Record<string, string> = {};
				a.equalValues(actual, expected);
			});
		});
		await assertions.run();
		a.equal(assertions.toJSON().tests[0]?.results[0]?.success, false);
	});

	s.test('assertions provide default messages', async a => {
		const assertions = spec('assertions', s => {
			s.test('ok', a => a.ok(true));
			s.test('assert', a => a.assert(true));
			s.test('failed ok', a => a.ok(false));
			s.test('explicit', a => a.ok(true, 'Explicit message'));
		});
		await assertions.run();
		const results = assertions.toJSON().tests.map(test => test.results[0]);
		a.equal(results[0]?.message, 'Expected value to be truthy');
		a.equal(results[1]?.message, 'Expected value to be truthy');
		a.equal(
			results[2]?.failureMessage,
			'Assertion failed: Expected value to be truthy',
		);
		a.equal(results[3]?.message, 'Explicit message');
		a.throws(() => a.assert(false), {
			message: 'Expected value to be truthy',
		});
	});

	s.test('afterAll failures are reported', async a => {
		const assertions = spec('cleanup', s => {
			s.afterAll(() => {
				throw new Error('cleanup failed');
			});
		});
		await assertions.run();
		a.equal(assertions.toJSON().results[0]?.failureMessage, 'cleanup failed');
	});

	s.test('grep runs matching tests in nested specifications', async a => {
		let matchingRuns = 0;
		let excludedRuns = 0;
		const nested = spec('nested', s => {
			s.test('matching test', a => {
				matchingRuns++;
				a.ok(true);
			});
			s.test('excluded test', a => {
				excludedRuns++;
				a.ok(true);
			});
		});
		const assertions = spec('root', s => s.addSpec(nested));

		await assertions.run(/matching test/);

		a.equal(matchingRuns, 1);
		a.equal(excludedRuns, 0);
		a.equal(assertions.toJSON().tests[0]?.tests.length, 1);
	});

	s.test('specifications run sibling tests concurrently', async a => {
		const order: string[] = [];
		const assertions = spec({ name: 'concurrent' }, s => {
			s.test('first', async a => {
				order.push('first start');
				await Promise.resolve();
				order.push('first end');
				a.ok(true);
			});
			s.test('second', a => {
				order.push('second');
				a.ok(true);
			});
		});

		await assertions.run();

		a.equalValues(order, ['first start', 'second', 'first end']);
	});

	s.test('testElement callback failures', async a => {
		if ((await runner?.({ type: 'testElement' }))?.success) {
			const syncError = new Error('synchronous callback error');
			const asyncError = new Error('asynchronous callback error');
			const order: string[] = [];
			const assertions = spec('element callbacks', s => {
				s.testElement('throws', a => {
					order.push('sync');
					a.ok(true);
					throwCallbackError(syncError);
				});
				s.testElement('rejects', async a => {
					a.ok(true);
					await Promise.resolve();
					order.push('async');
					throwCallbackError(asyncError);
				});
				s.testElement('runs next', a => {
					order.push('next');
					a.ok(true);
				});
			});
			await assertions.run();

			const { tests } = assertions.toJSON();
			a.equalValues(order, ['sync', 'async', 'next']);
			a.equalValues(
				tests.map(test => test.results.map(result => result.success)),
				[[true, false], [true, false], [true]],
			);
			a.equal(tests[0]?.results[1]?.failureMessage, syncError.message);
			a.equal(tests[0]?.results[1]?.stack, syncError.stack);
			a.equal(tests[1]?.results[1]?.failureMessage, asyncError.message);
			a.equal(tests[1]?.results[1]?.stack, asyncError.stack);
		} else a.ok(true, 'testElement method not supported');
	});

	s.test('proxy registrations are released by their owner', async a => {
		const commands: RunnerCommand[] = [];
		const previousRunner = globalThis.__cxlRunner;
		globalThis.__cxlRunner = async command => {
			if (command.type === 'concurrency')
				return { success: false, failureMessage: 'No concurrency limit' };
			commands.push(command);
			return { success: true, failureMessage: 'Proxy' };
		};
		try {
			const assertions = spec('proxy', s => {
				s.test('owner', async a => {
					await a.proxy('/static', 'http://127.0.0.1:8122');
					await a.proxy('/api', {
						target: 'http://127.0.0.1:8123',
						command: 'node',
						args: ['server.js'],
					});
				});
			});
			await assertions.run();
		} finally {
			globalThis.__cxlRunner = previousRunner;
		}

		a.equal(globalThis.__cxlRunner, previousRunner);
		a.equal(commands[0]?.type, 'proxy');
		a.equal(commands[1]?.type, 'proxyService');
		a.equal(commands[2]?.type, 'proxyRelease');
		a.equal(commands[3]?.type, 'proxyRelease');
		if (
			commands[0]?.type === 'proxy' &&
			commands[1]?.type === 'proxyService' &&
			commands[2]?.type === 'proxyRelease' &&
			commands[3]?.type === 'proxyRelease'
		)
			a.equalValues(
				[commands[0].registrationId, commands[1].registrationId],
				[commands[2].registrationId, commands[3].registrationId],
			);
	});

	s.test('spyFn preserves method parameters', a => {
		const subject = ref<Record<string, unknown>>();
		const spy = a.spyFn(subject, 'next');
		const settings = { source: { theme: 'dark' } };

		subject.next(settings);

		a.equal(spy.lastEvent?.arguments[0], settings);
	});

	s.test('benchmark', it => {
		it.afterAll(() => {
			const results = suite.toJSON().tests
				.find(test => test.name === 'benchmark')?.tests
				.flatMap(test => test.results);
			it.ok(results?.every(result => result.data?.type !== 'benchmark'));
		});
		it.should('measure the current test', async (a: TestApi) => {
			const measurement = spec('measurement', async b => {
				await b.benchmark(() => 1, {
					warmup: 0,
					sampleTime: 1,
					samples: 3,
				});
			});
			await measurement.run();
			const result = measurement.toJSON().results[0];
			a.assert(result?.data?.type === 'benchmark');
			a.equal(result.data.values.length, 3);
			a.ok(result.data.iterations > 0);
			a.ok(result.data.median >= 0);
		});

		it.should('reject multiple measurements', async a => {
			const measurement = spec('measurement', async b => {
				await b.benchmark(() => 1, {
					warmup: 0,
					sampleTime: 1,
					samples: 1,
				});
				b.throws(() => void b.benchmark(() => 1), {
					message: 'benchmark() called multiple times',
				});
			});
			await measurement.run();
			a.equal(measurement.toJSON().results[1]?.success, true);
		});
	});
});

export default suite;

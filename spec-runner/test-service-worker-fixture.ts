import { spec } from '@cxl/spec';

export default spec('service worker fixture', s => {
	s.test('module import and replacement', async a => {
		let registration: ServiceWorkerRegistration | undefined;
		try {
			for (const version of [1, 2]) {
				registration = await navigator.serviceWorker.register(
					`./service-worker.js?version=${version}`,
					{ type: 'module' },
				);
				const worker =
					registration.installing ??
					registration.waiting ??
					registration.active;
				if (!worker) {
					a.ok(worker, 'Service worker is not running.');
					break;
				}
				if (worker.state !== 'activated')
					await new Promise<void>((resolve, reject) => {
						worker.addEventListener('statechange', () => {
							if (worker.state === 'activated') resolve();
							else if (worker.state === 'redundant')
								reject(
									new Error(
										'Service worker became redundant.',
									),
								);
						});
					});
				const value = await new Promise<unknown>(resolve => {
					const channel = new MessageChannel();
					channel.port1.onmessage = event => {
						channel.port1.close();
						resolve(event.data);
					};
					worker.postMessage(undefined, [channel.port2]);
				});
				a.equal(value, 41 + version);
			}
		} finally {
			await registration?.unregister();
		}
	});
});

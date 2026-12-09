export async function waitForProxy(url: string) {
	const signal = AbortSignal.timeout(2000);
	while (!signal.aborted) {
		const body = await fetch(url, { signal })
			.then(response => response.text())
			.catch(() => undefined);
		if (body === 'GET /ready ') return;
		if (!signal.aborted)
			await new Promise(resolve => setTimeout(resolve, 50));
	}
	throw new Error(`Managed proxy fixture did not become ready at ${url}`);
}

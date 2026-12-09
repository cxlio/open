import { spec } from '@cxl/spec';
import { waitForProxy } from './test-proxy-readiness.js';

export default spec('managed proxy fixture', async s => {
	await s.proxy('/managed', {
		target: 'http://127.0.0.1:43123',
		command: 'node',
		args: ['./test-proxy-server.js', '43123'],
	});
	await waitForProxy('/managed/ready');

	s.test('forwards requests', async a => {
		const response = await fetch('/managed/hello?value=1');
		a.equal(await response.text(), 'GET /hello?value=1 ');
	});
});

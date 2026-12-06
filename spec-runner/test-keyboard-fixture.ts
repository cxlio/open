import { spec } from '@cxl/spec';

export default spec('keyboard fixture', s => {
	s.testElement('modifier chords', async a => {
		const input = document.createElement('input');
		const events: string[] = [];
		input.addEventListener('keydown', event => {
			events.push(
				`${event.type}:${event.key}:${event.ctrlKey}:${event.shiftKey}`,
			);
		});
		input.addEventListener('keyup', event => {
			events.push(
				`${event.type}:${event.key}:${event.ctrlKey}:${event.shiftKey}`,
			);
		});
		a.dom.append(input);

		await a.action({ type: 'keyDown', value: 'Control', element: input });
		await a.action({ type: 'press', value: 'A', element: input });
		await a.action({ type: 'keyUp', value: 'Control', element: input });
		await a.action({ type: 'keyDown', value: 'Shift', element: input });
		await a.action({ type: 'press', value: 'ArrowDown', element: input });
		await a.action({ type: 'keyUp', value: 'Shift', element: input });

		a.equal(
			events.join(','),
			[
				'keydown:Control:true:false',
				'keydown:A:true:false',
				'keyup:A:true:false',
				'keyup:Control:false:false',
				'keydown:Shift:false:true',
				'keydown:ArrowDown:false:true',
				'keyup:ArrowDown:false:true',
				'keyup:Shift:false:false',
			].join(','),
		);
	});

	s.testElement(
		'acts on the exact Element inside nested open roots',
		async a => {
			const outside = document.createElement('input');
			outside.id = 'control';
			a.dom.before(outside);
			a.afterAll(() => outside.remove());
			const decoy = document.createElement('input');
			decoy.id = 'control';
			const host = document.createElement('div');
			host.tabIndex = 0;
			a.dom.append(decoy, host);
			const outer = host.attachShadow({ mode: 'open' });
			const innerHost = outer.appendChild(document.createElement('div'));
			const inner = innerHost.attachShadow({ mode: 'open' });
			const input = inner.appendChild(document.createElement('input'));
			input.id = decoy.id;

			const events: string[] = [];
			for (const [name, control] of [
				['input', input],
				['host', host],
				['decoy', decoy],
				['outside', outside],
			] as const)
				for (const type of ['pointerover', 'click', 'input'])
					control.addEventListener(type, event => {
						if (
							event.isTrusted &&
							event.composedPath()[0] === control
						)
							events.push(`${name}:${type}`);
					});

			await a.hover(input);
			await a.action({ type: 'click', element: input });
			await a.action({ type: 'type', element: input, value: 'x' });
			a.equal(
				events.join(','),
				'input:pointerover,input:click,input:input',
			);
			a.equal(input.value, 'x');
			a.equal(decoy.value, '');

			await a.action({ type: 'type', element: '#control', value: 'y' });
			a.equal(decoy.value, 'y');
			a.equal(input.value, 'x');

			a.equal(outside.value, '');

			const checkMissing = async () => {
				const error = await a
					.action({ type: 'click', element: input })
					.then(
						() => '',
						(error: Error) => error.message,
					);
				a.ok(
					error.includes('not found'),
					error || 'Detached action unexpectedly succeeded',
				);
			};
			const eventCount = events.length;
			host.remove();
			await checkMissing();
			a.dom.append(host);
			input.remove();
			await checkMissing();
			a.equal(events.length, eventCount);
		},
	);
});

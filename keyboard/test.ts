import { TestApi, spec, mockFn } from '@cxl/spec';
import {
	type KeyboardLayout,
	normalize,
	parseKey,
	handleKeyboard,
	enUsKeyboardLayout,
} from './index.js';

export default spec('keyboard', s => {
	s.test('normalize', it => {
		it.should('handle empty and null inputs', a => {
			a.equal(normalize(''), '');
		});

		it.should('parse single keys', a => {
			a.equal(normalize('  x  '), 'x');
			a.equal(normalize('ctrl+x'), 'ctrl+x');
		});

		it.should('parse multiple keys', a => {
			a.equal(normalize('  x  y'), 'x y');
			a.equal(normalize('x    y'), 'x y');
			a.equal(normalize('ctrl+shift+x'), 'ctrl+shift+x');
		});

		it.should('parse mod key', a => {
			const layout: KeyboardLayout = {
				...enUsKeyboardLayout,
				modKey: 'ctrlKey',
				modName: 'meta',
			};
			a.equal(normalize('mod+x', layout), 'ctrl+x');
			a.equal(normalize('x+mod', layout), 'ctrl+x');
			a.equal(normalize('MOD+X', layout), 'ctrl+x');
			layout.modKey = 'metaKey';
			a.equal(normalize('mod+x', layout), 'meta+x');
			a.equal(normalize('x+mod', layout), 'meta+x');
			a.equal(normalize('MOD+X', layout), 'meta+x');
		});

		it.should('normalize shifted keys', a => {
			a.equal(normalize('%'), 'shift+5');
			a.equal(normalize('shift+A'), 'shift+a');
			a.equal(normalize('shift+y'), 'shift+y');
			a.equal(normalize('shift+ctrl+5'), 'ctrl+shift+5');
			a.equal(normalize('ctrl+%'), 'ctrl+shift+5');
		});

		it.should('handle non character keys', a => {
			a.equal(normalize(':'), 'shift+;');
			a.equal(normalize('/'), '/');
			a.equal(normalize('.'), '.');
			a.equal(normalize('?'), 'shift+/');
			a.equal(normalize('shift+/'), 'shift+/');
			a.equal(normalize('shift+?'), 'shift+/');
			a.equal(normalize('ctrl+:'), 'ctrl+shift+;');
			a.equal(normalize('ctrl+shift+?'), 'ctrl+shift+/');
			a.equal(normalize(';'), ';');
		});

		it.should('normalize literal plus keys', a => {
			a.equal(normalize('+'), 'shift+=');
			a.equal(normalize('shift++'), 'shift+=');
			a.equal(normalize('ctrl++'), 'ctrl+shift+=');
			a.equal(normalize('ctrl++ x'), 'ctrl+shift+= x');
			a.equal(normalize('x +'), 'x shift+=');
			a.equal(normalize('+', { shiftMap: { '+': '1' } }), 'shift+1');
		});

		it.should('match browser key names to live shortcuts', a => {
			const element = a.element('div');
			let live = '';
			a.afterAll(handleKeyboard({
				element,
				onKey: key => {
					live = key;
					return true;
				},
			}));

			for (const [key, token] of Object.entries({
				ArrowUp: 'up',
				ArrowDown: 'down',
				ArrowLeft: 'left',
				ArrowRight: 'right',
				Escape: 'esc',
			})) {
				for (const ctrlKey of [false, true]) {
					const prefix = ctrlKey ? 'ctrl+' : '';
					element.dispatchEvent(
						new KeyboardEvent('keydown', { key, code: key, ctrlKey }),
					);
					a.equal(live, prefix + token);
					a.equal(normalize(prefix + key), live);
					a.equal(normalize(live), live);
				}
			}
		});

		it.should('respect custom translation of browser key names', a => {
			const input = 'Ctrl+ArrowLeft Escape';
			const layout: KeyboardLayout = {
				translate: ({ key, code }) => code || 'custom-' + key,
			};
			a.equal(normalize(input, layout), 'ctrl+custom-arrowleft custom-escape');
			a.equal(normalize(input), 'ctrl+left esc');
		});

		it.should('keep codes empty for a replaced default translator', a => {
			const { translate } = enUsKeyboardLayout;
			try {
				enUsKeyboardLayout.translate = ({ code, key }) => code || key;
				a.equal(normalize('ArrowLeft Escape', enUsKeyboardLayout), 'arrowleft escape');
			} finally {
				enUsKeyboardLayout.translate = translate;
			}
		});

		it.should('normalize special keys with modifiers', a => {
			const layout: KeyboardLayout = {
				...enUsKeyboardLayout,
				altName: 'alt',
			};
			a.equal(normalize('ctrl+alt+del', layout), 'ctrl+alt+del');
			a.equal(normalize('ctrl+shift+esc'), 'ctrl+shift+esc');
		});

		it.should('handle case sensitivity', a => {
			a.equal(normalize('CTRL+A'), 'ctrl+a');
			a.equal(normalize('Shift+Y'), 'shift+y');
		});

		it.should('handle complex sequences', a => {
			a.equal(
				normalize(' ctrl + shift + x   ctrl+y'),
				'ctrl+shift+x ctrl+y',
			);
		});
	});

	s.should('ignore spaces around modifier separators', a => {
		for (const input of ['ctrl + x', 'ctrl +x', 'ctrl+ x']) {
			a.equal(normalize(input), 'ctrl+x');
			a.equalValues(parseKey(input), parseKey('ctrl+x'));
		}
	});

	s.should('join trailing modifiers on literal plus keys only', a => {
		for (const [input, compact, count] of [
			['+ + Ctrl', '++Ctrl', 1],
			['+ +Ctrl', '++Ctrl', 1],
			['Ctrl++ + Alt', 'Ctrl+++Alt', 1],
			['+ + Ctrl Y', '++Ctrl Y', 2],
			['+ +', 'shift+= shift+=', 2],
			['+ + ctrl+y', 'shift+= shift+= ctrl+y', 3],
		] as const) {
			const events = parseKey(input);
			a.equal(events.length, count);
			a.equalValues(events, parseKey(compact));
			a.equal(normalize(input), normalize(compact));
		}
		a.equalValues(parseKey('+ + Ctrl Y').slice(1), parseKey('y'));
	});

	s.should('join spaced trailing modifiers without consuming later keys', a => {
		for (const modKey of ['ctrlKey', 'metaKey'] as const) {
			const layout = { ...enUsKeyboardLayout, modKey };
			for (const input of ['X + Mod', 'X +Mod']) {
				a.equalValues(parseKey(input, layout), parseKey('X+Mod', layout));
				a.equal(normalize(input, layout), normalize('X+Mod', layout));
			}
		}
		for (const [input, expected] of [
			['Ctrl + X + Shift', 'ctrl+shift+x'],
			['X + Ctrl Y', 'ctrl+x y'],
			['X + Command', 'meta+x'],
			['x +', 'x shift+='],
			['ctrl++ x', 'ctrl+shift+= x'],
			['x + y', 'x shift+= y'],
			['x + ctrl+y', 'x shift+= ctrl+y'],
			['x + ctrl + shift + y', 'x shift+= ctrl+shift+y'],
			['x + ctrl + shift', 'ctrl+shift+x'],
		] as const) {
			a.equalValues(parseKey(input), parseKey(expected));
			a.equal(normalize(input, { ...enUsKeyboardLayout, modName: 'meta' }), expected);
		}
	});

	s.should('parse long shortcuts and subsequent mixed-case input', (a: TestApi) => {
		const count = 8000;
		const input = 'CTRL+X '.repeat(count).trim();
		const events = parseKey(input);
		a.equal(events.length, count);
		a.assert(events.every(event => event.ctrlKey && event.key === 'x'));
		a.equal(normalize(input), 'ctrl+x '.repeat(count).trim());

		a.equalValues(parseKey('ShIfT+Y'), parseKey('shift+y'));
		a.equal(normalize('ShIfT+Y'), 'shift+y');
	});

	s.test('parseKey', it => {
		it.should(
			'correctly parse simple keys without modifiers',
			(a: TestApi) => {
				const result = parseKey('a');
				a.equal(result.length, 1);
				a.assert(result[0]);
				a.equal(result[0].key, 'a');
				a.equal(result[0].shiftKey, false);
				a.equal(result[0].ctrlKey, false);
				a.equal(result[0].altKey, false);
				a.equal(result[0].metaKey, false);
			},
		);

		it.should('correctly parse modifier keys', (a: TestApi) => {
			const result = parseKey('shift+b');
			a.equal(result.length, 1);
			a.assert(result[0]);
			a.equal(result[0].key, 'b');
			a.equal(result[0].shiftKey, true);
			a.equal(result[0].ctrlKey, false);
			a.equal(result[0].altKey, false);
			a.equal(result[0].metaKey, false);
		});

		it.should(
			'correctly parse multiple keys with modifiers',
			(a: TestApi) => {
				const result = parseKey('ctrl+alt+del');
				a.equal(result.length, 1);
				a.assert(result[0]);
				a.equal(result[0].key, 'del');
				a.equal(result[0].shiftKey, false);
				a.equal(result[0].ctrlKey, true);
				a.equal(result[0].altKey, true);
				a.equal(result[0].metaKey, false);
			},
		);

		it.should('handle key sequences separated by spaces', (a: TestApi) => {
			const result = parseKey('ctrl+a ctrl+b');
			a.equal(result.length, 2);
			a.assert(result[0] && result[1]);
			a.equal(result[0].key, 'a');
			a.equal(result[0].ctrlKey, true);
			a.equal(result[1].key, 'b');
			a.equal(result[1].ctrlKey, true);
		});

		it.should('reset modifiers between spaced shortcuts', (a: TestApi) => {
			const result = parseKey(' ctrl + shift + x   ctrl+y');
			a.equal(result.length, 2);
			const [x, y] = result;
			a.assert(x && y);
			a.equal(x.key, 'x');
			a.equal(x.ctrlKey, true);
			a.equal(x.shiftKey, true);
			a.equal(y.key, 'y');
			a.equal(y.ctrlKey, true);
			a.equal(y.shiftKey, false);
		});

		it.should('reset modifiers after a literal plus', (a: TestApi) => {
			const result = parseKey('ctrl++ x', enUsKeyboardLayout);
			a.equal(result.length, 2);
			const [plus, x] = result;
			a.assert(plus && x);
			a.equal(plus.key, '=');
			a.equal(plus.ctrlKey, true);
			a.equal(plus.shiftKey, true);
			a.equal(plus.altKey, false);
			a.equal(plus.metaKey, false);
			a.equal(x.key, 'x');
			a.equal(x.ctrlKey, false);
			a.equal(x.shiftKey, false);
			a.equal(x.altKey, false);
			a.equal(x.metaKey, false);
		});

		it.should('map mod key to the correct modifier', (a: TestApi) => {
			const layout = enUsKeyboardLayout;
			const result = parseKey('mod+c', { ...layout, modKey: 'ctrlKey' });
			a.assert(result[0]);
			a.equal(result.length, 1);
			a.equal(result[0].key, 'c');
			a.equal(result[0].ctrlKey, true);
			const result2 = parseKey('mod+c', { ...layout, modKey: 'metaKey' });
			a.equal(result2.length, 1);
			a.assert(result2[0]);
			a.equal(result2[0].key, 'c');
			a.equal(result2[0].metaKey, true);
		});

		it.should('handle shifted characters correctly', (a: TestApi) => {
			const result = parseKey('shift+1');
			a.equal(result.length, 1);
			a.assert(result[0]);
			a.equal(result[0].key, '1'); // assuming shift+1 maps to '@' in shiftMap
			a.equal(result[0].shiftKey, true);
		});
		it.should('handle keys with special characters', (a: TestApi) => {
			const result = parseKey('ctrl+shift+1');
			a.equal(result.length, 1);
			a.assert(result[0]);
			a.equal(result[0].key, '1');
			a.equal(result[0].ctrlKey, true);
			a.equal(result[0].shiftKey, true);
		});

		it.should('handle unsupported modifier combinations', (a: TestApi) => {
			const result = parseKey('ctrl+alt+meta+z');
			a.equal(result.length, 1);
			a.assert(result[0]);
			a.equal(result[0].key, 'z');
			a.equal(result[0].ctrlKey, true);
			a.equal(result[0].altKey, true);
			a.equal(result[0].metaKey, true);
		});
		it.should('correctly parse special character keys', (a: TestApi) => {
			const result = parseKey('ctrl+alt+!');
			a.equal(result.length, 1);
			a.assert(result[0]);
			a.equal(result[0].key, '1');
			a.equal(result[0].ctrlKey, true);
			a.equal(result[0].altKey, true);
			a.equal(result[0].shiftKey, true);
		});

		it.should('handle unsupported character sequences', (a: TestApi) => {
			const result = parseKey('ctrl+alt+ctrl+z');
			a.equal(result.length, 1);
			a.assert(result[0]);
			a.equal(result[0].key, 'z');
			a.equal(result[0].ctrlKey, true);
			a.equal(result[0].altKey, true);
		});
	});

	s.test('handleKeyboard', it => {
		for (const [digit, key] of [
			['8', 'ArrowUp'],
			['2', 'ArrowDown'],
			['4', 'ArrowLeft'],
			['6', 'ArrowRight'],
		] as const) {
			const keypad = 'Numpad' + digit;
			it.should(`match ${keypad} to ${key} only during navigation`, a => {
				const element = a.element('div');
				let expected = '';
				let live = '';
				let entry = '';
				a.afterAll(handleKeyboard({
					element,
					onKey(value, sequence) {
						live = value;
						entry = sequence.join(' ');
						return value === expected;
					},
				}));

				function check(init: KeyboardEventInit, shortcut: string) {
					expected = normalize(shortcut);
					const event = new KeyboardEvent('keydown', { ...init, cancelable: true });
					element.dispatchEvent(event);
					a.equal(live, expected);
					a.equal(entry, expected);
					a.equal(event.defaultPrevented, true);
				}

				for (const ctrlKey of [false, true])
					for (const code of [key, keypad])
						check({ code, key, ctrlKey }, ctrlKey ? 'Ctrl+' + key : key);
				check({ code: keypad, key: digit }, digit);
			});

			it.should(`preserve custom translation of ${keypad} navigation`, a => {
				const element = a.element('div');
				let live = '';
				a.afterAll(handleKeyboard({
					element,
					layout: { translate: ev => ev.code + ':' + ev.key },
					onKey(value) {
						live = value;
						return false;
					},
				}));
				const event = new KeyboardEvent('keydown', { code: keypad, key, cancelable: true });
				element.dispatchEvent(event);
				a.equal(live, keypad + ':' + key);
				a.equal(event.defaultPrevented, false);
			});
		}

		it.should('keep the raw arrow fallback for missing or mismatched codes', a => {
			const element = a.element('div');
			let live = '';
			a.afterAll(handleKeyboard({
				element,
				onKey(value) {
					live = value;
					return true;
				},
			}));
			for (const code of ['', 'Numpad2']) {
				element.dispatchEvent(new KeyboardEvent('keydown', { code, key: 'ArrowUp' }));
				a.equal(live, 'arrowup');
			}
		});

		it.should('normalize mapped keypad bases in sequence candidates and entries', a => {
			const element = a.element('div');
			const layout = { shiftMap: { '+': 'A', '*': 'MiX' } };
			const candidates: string[] = [];
			let entries: string[] = [];
			a.afterAll(handleKeyboard({
				element,
				layout,
				delay: Infinity,
				onKey(value, sequence) {
					candidates.push(value);
					entries = sequence.slice();
					return false;
				},
			}));
			element.dispatchEvent(new KeyboardEvent('keydown', {
				key: '+', code: 'NumpadAdd',
			}));
			element.dispatchEvent(new KeyboardEvent('keydown', {
				key: '*', code: 'NumpadMultiply', ctrlKey: true, shiftKey: true,
			}));
			const add = normalize('+', layout);
			const multiply = normalize('ctrl+*', layout);
			a.equalValues(entries, [add, multiply]);
			a.equalValues(candidates, [add, add + ' ' + multiply, multiply]);
		});

		for (const [key, keypad, main] of [
			['+', 'NumpadAdd', 'Equal'],
			['*', 'NumpadMultiply', 'Digit8'],
		] as const) {
			it.should(`match ${keypad} to literal and main keyboard shortcuts`, a => {
				const element = a.element('div');
				let live: string;
				let entry: string;
				a.afterAll(handleKeyboard({
					element,
					onKey(value, sequence) {
						live = value;
						entry = sequence.join(' ');
						return true;
					},
				}));
				for (const ctrlKey of [false, true]) {
					const expected = normalize(ctrlKey ? 'ctrl+' + key : key);
					for (const code of [keypad, main]) {
						const shiftKey = code === main;
						const event = new KeyboardEvent('keydown', {
							key, code, ctrlKey, shiftKey,
						});
						live = '';
						entry = '';
						element.dispatchEvent(event);
						a.equal(live, expected);
						a.equal(entry, expected);
						a.equal(normalize(live), live);
						a.equal(event.shiftKey, shiftKey);
					}
				}
			});

			it.should(`keep raw ${keypad} with an undefined shift map`, a => {
				const element = a.element('div');
				let live = '';
				a.afterAll(handleKeyboard({
					element,
					layout: { shiftMap: undefined },
					onKey(value) {
						live = value;
						return true;
					},
				}));
				element.dispatchEvent(new KeyboardEvent('keydown', { key, code: keypad }));
				a.equal(live, key);
			});

			it.should(`preserve custom translation of ${keypad}`, a => {
				const element = a.element('div');
				let live = '';
				a.afterAll(handleKeyboard({
					element,
					layout: {
						translate: ev => ev.ctrlKey && !ev.shiftKey ? ev.code : '',
					},
					onKey(value) {
						live = value;
						return true;
					},
				}));
				element.dispatchEvent(new KeyboardEvent('keydown', {
					key, code: keypad, ctrlKey: true,
				}));
				a.equal(live, 'ctrl+' + keypad);
			});
		}

		for (const consumed of [false, true]) {
			it.should(`pass the original event when consumed=${consumed}`, a => {
				const parent = a.element('div');
				const element = document.createElement('div');
				parent.append(element);
				let propagated = 0;
				parent.addEventListener('keydown', () => propagated++);
				const event = new KeyboardEvent('keydown', {
					key: 'x',
					bubbles: true,
					cancelable: true,
				});
				let called = 0;
				a.afterAll(handleKeyboard({
					element,
					onKey: (key, sequence, received) => {
						called++;
						a.equal(key, 'x');
						a.equal(sequence.join(' '), 'x');
						a.equal(received, event);
						return consumed;
					},
				}));
				a.equal(element.dispatchEvent(event), !consumed);
				a.equal(called, 1);
				a.equal(event.defaultPrevented, consumed);
				a.equal(propagated, consumed ? 0 : 1);
			});
		}

		for (const keys of ['ab', 'xab']) {
			it.should(`reset after consuming a in ${keys} with infinite delay`, a => {
				const element = a.element('div');
				const calls: string[] = [];
				let sequence: string[] = [];
				a.afterAll(handleKeyboard({
					element,
					delay: Infinity,
					onKey: (key, current) => {
						calls.push(key);
						sequence = current;
						return key === 'a' || key === 'a b';
					},
				}));
				for (const key of keys) {
					const event = new KeyboardEvent('keydown', { key, cancelable: true });
					element.dispatchEvent(event);
					a.equal(event.defaultPrevented, key === 'a');
				}
				a.equal(calls.join(','), keys === 'ab' ? 'a,b' : 'x,x a,a,b');
				a.equal(sequence.join(','), 'b');
			});
		}

		it.should('try translated suffixes in order and reset after a match', a => {
			const element = a.element('div');
			const calls: string[] = [];
			let current: KeyboardEvent;
			let expected: string[] = [];
			a.afterAll(handleKeyboard({
				element,
				delay: Infinity,
				layout: { translate: ({ key }) => key === 'a' ? 'two words' : key },
				onKey(candidate, sequence, event) {
					calls.push(candidate);
					a.equalValues(sequence, expected);
					a.equal(event, current);
					return candidate === 'b c';
				},
			}));

			for (const key of 'abcd') {
				current = new KeyboardEvent('keydown', { key, cancelable: true });
				expected.push(key === 'a' ? 'two words' : key);
				element.dispatchEvent(current);
				a.equal(current.defaultPrevented, key === 'c');
				if (key === 'c') expected = [];
			}
			a.equalValues(calls, [
				'two words',
				'two words b', 'b',
				'two words b c', 'b c',
				'd',
			]);
		});

		it.should('pass the current event to every sequence suffix attempt', a => {
			const element = a.element('div');
			const first = new KeyboardEvent('keydown', { key: 'a' });
			const current = new KeyboardEvent('keydown', { key: 'b' });
			const calls: { key: string; event: KeyboardEvent }[] = [];
			a.afterAll(handleKeyboard({
				element,
				delay: Infinity,
				onKey: (key, _sequence, event) => {
					calls.push({ key, event });
					return false;
				},
			}));
			element.dispatchEvent(first);
			element.dispatchEvent(current);
			a.equal(calls.length, 3);
			a.equal(calls[0]?.key, 'a');
			a.equal(calls[0]?.event, first);
			a.equal(calls[1]?.key, 'a b');
			a.equal(calls[1]?.event, current);
			a.equal(calls[2]?.key, 'b');
			a.equal(calls[2]?.event, current);
		});

		it.should('allow browser text entry while consuming control shortcuts', async a => {
			const input = a.element('input');
			let inputEvents = 0;
			let shortcuts = 0;
			input.addEventListener('beforeinput', () => inputEvents++);
			const dispose = handleKeyboard({
				element: input,
				delay: 0,
				onKey: key => {
					if (key !== 'ctrl+x') return false;
					shortcuts++;
					return true;
				},
			});
			a.afterAll(dispose);
			a.equal(
				(await a.action({ type: 'type', value: 'hello', element: input })).success,
				true,
			);
			a.equal(input.value, 'hello');
			a.equal(inputEvents, 5);
			await a.action({ type: 'keyDown', value: 'Control', element: input });
			await a.action({ type: 'press', value: 'x', element: input });
			await a.action({ type: 'keyUp', value: 'Control', element: input });
			a.equal(shortcuts, 1);
			a.equal(input.value, 'hello');
			a.equal(inputEvents, 5);
		});

		for (const capture of [false, true]) {
			it.should(`leave text input events untouched with capture=${capture}`, (a: TestApi) => {
				const element = a.element('div');
				const input = document.createElement('input');
				element.append(input);
				let translated = 0;
				let called = 0;
				let propagated = 0;
				const dispose = handleKeyboard({
					element,
					capture,
					layout: {
						translate: () => {
							translated++;
							return 'x';
						},
					},
					onKey: () => {
						called++;
						return true;
					},
				});
				element.parentElement?.addEventListener('keydown', () => propagated++);
				for (const init of [
					{ key: 'Enter', isComposing: true },
					{ key: 'Escape', isComposing: true },
					{ key: 'x', keyCode: 229 },
					{
						key: '@',
						code: 'KeyQ',
						ctrlKey: true,
						altKey: true,
						modifierAltGraph: true,
					},
					{ key: '€', code: 'KeyE', modifierAltGraph: true },
				]) {
					const event = new KeyboardEvent('keydown', {
						...init,
						bubbles: true,
						cancelable: true,
					});
					a.assert(input.dispatchEvent(event));
					a.equal(event.defaultPrevented, false);
				}
				a.equal(translated, 0);
				a.equal(called, 0);
				a.equal(propagated, 5);
				dispose();
			});

			it.should(`track composition and reset sequences with capture=${capture}`, (a: TestApi) => {
				const element = a.element('div');
				const input = document.createElement('input');
				element.append(input);
				const keys: string[] = [];
				const dispose = handleKeyboard({
					element,
					capture,
					delay: Infinity,
					onKey: key => {
						keys.push(key);
						return false;
					},
				});
				input.dispatchEvent(
					new KeyboardEvent('keydown', { key: 'a', bubbles: true }),
				);
				input.dispatchEvent(
					new CompositionEvent('compositionstart', { bubbles: true }),
				);
				const event = new KeyboardEvent('keydown', {
					key: 'Enter',
					bubbles: true,
					cancelable: true,
				});
				a.equal(event.isComposing, false);
				a.assert(input.dispatchEvent(event));
				a.equal(keys.join(','), 'a');
				input.dispatchEvent(
					new CompositionEvent('compositionend', { bubbles: true }),
				);
				input.dispatchEvent(
					new KeyboardEvent('keydown', {
						key: 'Enter',
						keyCode: 229,
						bubbles: true,
					}),
				);
				input.dispatchEvent(
					new KeyboardEvent('keydown', { key: 'b', bubbles: true }),
				);
				a.equal(keys.join(','), 'a,b');
				dispose();
			});
		}

		it.should('preserve ordinary shortcuts and genuine Ctrl+Alt combinations', a => {
			const element = a.element('input');
			const keys: string[] = [];
			const dispose = handleKeyboard({
				element,
				layout: { altName: 'alt', modName: 'meta' },
				onKey: key => {
					keys.push(key);
					return true;
				},
			});
			for (const init of [
				{ ctrlKey: true },
				{ altKey: true },
				{ shiftKey: true },
				{ metaKey: true },
				{ ctrlKey: true, altKey: true },
			]) {
				const event = new KeyboardEvent('keydown', {
					key: 'x',
					code: 'KeyX',
					...init,
					cancelable: true,
				});
				a.equal(event.getModifierState('AltGraph'), false);
				a.equal(element.dispatchEvent(event), false);
				a.equal(event.defaultPrevented, true);
			}
			a.equal(keys.join(','), 'ctrl+x,alt+x,shift+x,meta+x,ctrl+alt+x');
			dispose();
		});

		it.should('ignore text events without appending keys or extending sequence timing', a => {
			let now = 1000;
			a.mock(Date, 'now', () => now);
			const element = a.element('input');
			const keys: string[] = [];
			const dispose = handleKeyboard({
				element,
				delay: 100,
				onKey: key => {
					keys.push(key);
					return false;
				},
			});
			element.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
			now += 25;
			element.dispatchEvent(new KeyboardEvent('keydown', { key: '@', modifierAltGraph: true }));
			element.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', isComposing: true }));
			element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229 }));
			now += 25;
			element.dispatchEvent(new KeyboardEvent('keydown', { key: 'b' }));
			a.equal(keys.join(','), 'a,a b,b');
			now += 75;
			element.dispatchEvent(new KeyboardEvent('keydown', { key: '@', modifierAltGraph: true }));
			element.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', isComposing: true }));
			element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229 }));
			now += 25;
			element.dispatchEvent(new KeyboardEvent('keydown', { key: 'c' }));
			a.equal(keys.join(','), 'a,a b,b,c');
			dispose();
		});

		it.should('remove composition listeners on disposal', a => {
			const element = a.element('input');
			let translated = 0;
			const options = {
				element,
				delay: Infinity,
				layout: {
					translate: () => {
						translated++;
						return 'x';
					},
				},
				onKey: () => false,
			};
			const dispose = handleKeyboard(options);
			element.dispatchEvent(new CompositionEvent('compositionstart'));
			dispose();
			element.dispatchEvent(new CompositionEvent('compositionend'));
			element.dispatchEvent(new KeyboardEvent('keydown', { key: 'x' }));
			a.equal(translated, 0);
			const keys: string[] = [];
			const disposeAgain = handleKeyboard({
				...options,
				onKey: key => {
					keys.push(key);
					return false;
				},
			});
			element.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
			element.dispatchEvent(new CompositionEvent('compositionstart'));
			element.dispatchEvent(new KeyboardEvent('keydown', { key: 'b' }));
			element.dispatchEvent(new CompositionEvent('compositionend'));
			element.dispatchEvent(new KeyboardEvent('keydown', { key: 'c' }));
			a.equal(keys.join(','), 'x,x');
			a.equal(translated, 2);
			disposeAgain();
		});

		it.should('fallback to en-US layout', (a: TestApi) => {
			const event = new KeyboardEvent('keydown', { key: 'Dead' });
			const event2 = new KeyboardEvent('keydown', {
				key: 'Dead',
				altKey: true,
				code: 'Quote',
			});
			const elementMock = a.element('div');
			const onKeyMock = mockFn(key => key === 'dead');
			const on = a.spyFn(elementMock, 'addEventListener');
			const dispose = handleKeyboard({
				element: elementMock,
				onKey: onKeyMock,
				layout: { altName: 'alt' },
				capture: false,
			});

			a.assert(typeof on.lastEvent?.arguments[1] === 'function');
			on.lastEvent.arguments[1](event);
			a.equal(onKeyMock.lastArguments, undefined);

			on.lastEvent.arguments[1](event2);
			a.equal(onKeyMock.lastArguments?.[0], `alt+'`);

			dispose();
		});
		it.should('handle Dead key code', (a: TestApi) => {
			const event = new KeyboardEvent('keydown', { key: 'Dead' });
			const event2 = new KeyboardEvent('keydown', {
				key: 'Dead',
				altKey: true,
				code: 'Quote',
			});
			const elementMock = a.element('div');
			const onKeyMock = mockFn(key => key === 'dead');
			const on = a.spyFn(elementMock, 'addEventListener');
			const dispose = handleKeyboard({
				element: elementMock,
				onKey: onKeyMock,
				layout: { altName: 'alt' },
				delay: 100,
				capture: false,
			});

			a.assert(typeof on.lastEvent?.arguments[1] === 'function');
			on.lastEvent.arguments[1](event);
			a.equal(onKeyMock.lastArguments, undefined);

			on.lastEvent.arguments[1](event2);
			a.equal(onKeyMock.lastArguments?.[0], `alt+'`);

			dispose();
		});
		it.should('handle arrow keys', (a: TestApi) => {
			const eventArrowUp = new KeyboardEvent('keydown', {
				code: 'ArrowUp',
				key: 'ArrowUp',
			});
			const eventArrowDown = new KeyboardEvent('keydown', {
				code: 'KeyQ',
				key: 'KeyQ',
			});
			const eventArrowLeft = new KeyboardEvent('keydown', {
				code: 'Digit0',
				key: 'Digit0',
			});
			const eventArrowRight = new KeyboardEvent('keydown', {
				code: 'ArrowRight',
				key: 'ArrowRight',
				altKey: true,
				metaKey: true,
			});

			const elementMock = a.element('div');
			const on = a.spyFn(elementMock, 'addEventListener');
			const onKeyMock = mockFn(_k => true);
			const dispose = handleKeyboard({
				element: elementMock,
				onKey: onKeyMock,
				delay: 100,
				layout: { altName: 'alt', modName: 'meta' },
				capture: false,
			});

			a.assert(typeof on.lastEvent?.arguments[1] === 'function');
			on.lastEvent.arguments[1](eventArrowUp);
			a.equal(onKeyMock.lastArguments?.[0], 'up');
			on.lastEvent.arguments[1](eventArrowDown);
			a.equal(onKeyMock.lastArguments?.[0], 'q');
			on.lastEvent.arguments[1](eventArrowLeft);
			a.equal(onKeyMock.lastArguments?.[0], '0');
			on.lastEvent.arguments[1](eventArrowRight);
			a.equal(onKeyMock.lastArguments?.[0], 'alt+meta+right');

			dispose();
		});
		it.should('call onKey with the correct sequence', (a: TestApi) => {
			// Setup a mock element
			const elementMock = a.element('div');
			const on = a.spyFn(elementMock, 'addEventListener');
			const off = a.spyFn(elementMock, 'removeEventListener');

			// Setup a mock callback
			const onKeyMock = mockFn(key => (key === 'a b' ? true : false));
			// Register the handler
			const dispose = handleKeyboard({
				element: elementMock,
				onKey: onKeyMock,
				delay: 100,
				layout: undefined,
				capture: false,
			});

			// Simulate keydown events
			const eventA = new KeyboardEvent('keydown', { key: 'a' });
			const eventB = new KeyboardEvent('keydown', { key: 'b' });

			// This will call the handler linked to the event
			a.assert(typeof on.lastEvent?.arguments[1] === 'function');
			on.lastEvent.arguments[1](eventA);
			a.equal(onKeyMock.lastArguments?.[0], 'a');
			on.lastEvent.arguments[1](eventB);
			a.equal(onKeyMock.lastArguments?.[0], 'a b');

			// Cleanup
			dispose();
			a.equal(off.lastEvent?.called, 3);
		});

		it.should('reset sequence after delay', (a: TestApi) => {
			const time = a.mockSetTimeout();
			const elementMock = a.element('div');
			const on = a.spyFn(elementMock, 'addEventListener');
			const off = a.spyFn(elementMock, 'removeEventListener');
			const onKeyMock = mockFn(key => (key === 'a b' ? true : false));
			const dispose = handleKeyboard({
				element: elementMock,
				onKey: onKeyMock,
				delay: 100,
				layout: undefined,
				capture: false,
			});

			// Simulate keydown event
			const eventA = new KeyboardEvent('keydown', { key: 'a' });
			a.assert(typeof on.lastEvent?.arguments[1] === 'function');
			on.lastEvent.arguments[1](eventA);

			// Advance time beyond delay
			time.advance(200);
			a.equal(onKeyMock.lastArguments?.[0], 'a');

			// Simulate another keydown event
			const eventC = new KeyboardEvent('keydown', { key: 'c' });
			on.lastEvent.arguments[1](eventC);
			a.equal(onKeyMock.lastArguments?.[0], 'c');

			// Cleanup
			dispose();
			a.equal(off.lastEvent?.called, 3);
		});

		it.should('handle rapid key presses correctly', (a: TestApi) => {
			const elementMock = a.element('div');
			const on = a.spyFn(elementMock, 'addEventListener');
			const onKeyMock = mockFn(key => key === 'x y');
			const dispose = handleKeyboard({
				element: elementMock,
				onKey: onKeyMock,
				delay: 100,
				layout: undefined,
				capture: false,
			});

			const eventX = new KeyboardEvent('keydown', { key: 'x' });
			const eventY = new KeyboardEvent('keydown', { key: 'y' });

			a.assert(typeof on.lastEvent?.arguments[1] === 'function');
			on.lastEvent.arguments[1](eventX);
			on.lastEvent.arguments[1](eventY);

			a.equal(onKeyMock.lastArguments?.[0], 'x y');

			dispose();
		});

		it.should(
			'verify event listener is removed on dispose',
			(a: TestApi) => {
				const elementMock = a.element('div');
				const off = a.spyFn(elementMock, 'removeEventListener');
				const dispose = handleKeyboard({
					element: elementMock,
					onKey: mockFn(() => true),
					delay: 100,
					layout: undefined,
					capture: false,
				});

				dispose();
				a.equal(off.lastEvent?.called, 3);
			},
		);
	});
});

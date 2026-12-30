import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Demo } from './demo';
import {
	DEFAULT_CONFIG,
	GPIOS,
	isReserved,
	mergeLog,
	type Edge,
	type LogEntry,
	type Mode,
	type PinState
} from './pins';
import { UartDecoder } from './server/uart';

function follow(demo: Demo, gpio: number) {
	const seen = { pins: [] as PinState[], edges: [] as Edge[], log: [] as LogEntry[] };
	const stop = demo.follow(gpio, {
		pins: (pins) => (seen.pins = pins),
		snapshot: ({ edges, log }) => ((seen.edges = [...edges]), (seen.log = log)),
		batch: ({ edges, log }) => (seen.edges.push(...edges), (seen.log = mergeLog(seen.log, log)))
	});
	return { seen, stop };
}

function expectAlternating(edges: Edge[]) {
	for (let i = 1; i < edges.length; i++) {
		expect(edges[i][1]).not.toBe(edges[i - 1][1]);
		expect(edges[i][0]).toBeGreaterThanOrEqual(edges[i - 1][0]);
	}
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('Demo', () => {
	it('opens with every mode in use and history behind it', () => {
		const demo = new Demo();
		const { seen, stop } = follow(demo, 4);
		stop();
		expect(new Set(seen.pins.map((p) => p.config?.mode))).toEqual(
			new Set([undefined, 'input', 'output', 'pwm', 'uart'])
		);
		for (const { gpio, config } of seen.pins) {
			if (!config || config.mode === 'pwm') continue;
			const { seen, stop } = follow(demo, gpio);
			stop();
			expect(seen.edges.length, `GPIO${gpio}`).toBeGreaterThan(1);
			if (config.mode !== 'input') expect(seen.log.length, `GPIO${gpio}`).toBeGreaterThan(0);
		}
	});

	it('takes every mode on every pin', () => {
		const demo = new Demo();
		demo.act(14, { type: 'release' });
		for (const gpio of GPIOS.filter((g) => !isReserved(g))) {
			for (const mode of ['input', 'output', 'pwm', 'uart'] as Mode[]) {
				demo.act(gpio, { type: 'configure', config: DEFAULT_CONFIG[mode] });
				const { seen, stop } = follow(demo, gpio);
				if (mode === 'output') demo.act(gpio, { type: 'send', bytes: [0x55] });
				vi.advanceTimersByTime(6000);
				stop();
				expect(seen.pins[gpio].config?.mode).toBe(mode);
				expectAlternating(seen.edges);
				if (mode !== 'pwm') expect(seen.edges.length, `GPIO${gpio} ${mode}`).toBeGreaterThan(1);
			}
		}
	});

	it('sends UART as real frames and hears them back', () => {
		const demo = new Demo();
		demo.act(8, { type: 'configure', config: DEFAULT_CONFIG.uart });
		const { seen, stop } = follow(demo, 8);
		demo.act(8, { type: 'send', bytes: [0x00, 0x48, 0xff] });
		vi.advanceTimersByTime(200);
		stop();
		expect(seen.log.map((e) => [e.dir, e.bytes])).toEqual([
			['tx', [0x00, 0x48, 0xff]],
			['rx', [0x00, 0x48, 0xff]]
		]);
		const decoder = new UartDecoder(9600);
		const bytes = [
			...seen.edges.map(([t, level]) => decoder.edge(t, level)),
			decoder.advance(Infinity)
		].filter((b) => b !== null);
		expect(bytes.map((b) => b.value)).toEqual([0x00, 0x48, 0xff, 0x00, 0x48, 0xff]);
		expect(bytes.every((b) => b.ok)).toBe(true);
	});

	it('stops sending when asked', () => {
		const demo = new Demo();
		demo.act(17, { type: 'configure', config: { mode: 'output', bitRate: 10 } });
		const { seen, stop } = follow(demo, 17);
		demo.act(17, { type: 'send', bytes: [0xff, 0xff] });
		vi.advanceTimersByTime(300);
		expect(seen.pins[17]).toMatchObject({ sending: true, level: 1 });
		demo.act(17, { type: 'stop' });
		vi.advanceTimersByTime(300);
		stop();
		expect(seen.pins[17]).toMatchObject({ sending: false, level: 0 });
	});

	it('frees the receiving pin on release', () => {
		const demo = new Demo();
		expect(() => demo.act(15, { type: 'release' })).toThrow('receiving for GPIO14');
		demo.act(14, { type: 'release' });
		const { seen, stop } = follow(demo, 14);
		stop();
		expect(seen.pins[14].config).toBeNull();
		expect(seen.pins[15].owner).toBeNull();
	});
});

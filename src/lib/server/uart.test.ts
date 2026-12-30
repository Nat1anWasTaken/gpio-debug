import { describe, expect, it } from 'vitest';
import { UartDecoder, type DecodedByte } from './uart';

/** The edges an 8N1 sender makes, each instant rounded down to pigpio's 5 µs samples. */
function edgesOf(bytes: number[], baud: number, sample = 5): [number, 0 | 1][] {
	const bit = 1e6 / baud;
	const edges: [number, 0 | 1][] = [];
	let level = 1;
	bytes.forEach((byte, n) => {
		const bits = [0, ...Array.from({ length: 8 }, (_, i) => (byte >> i) & 1), 1];
		bits.forEach((b, i) => {
			if (b === level) return;
			level = b;
			edges.push([Math.floor((1000 + (n * 10 + i) * bit) / sample) * sample, b as 0 | 1]);
		});
	});
	return edges;
}

function read(decoder: UartDecoder, edges: [number, 0 | 1][]) {
	const out = edges.map(([t, l]) => decoder.edge(t, l));
	out.push(decoder.advance(Infinity));
	return out.filter((b): b is DecodedByte => b !== null);
}

describe('UartDecoder', () => {
	it.each([300, 9600, 38400, 57600])('reads every byte value back to back at %i', (baud) => {
		const bytes = Array.from({ length: 256 }, (_, i) => i);
		const got = read(new UartDecoder(baud), edgesOf(bytes, baud));
		expect(got.map((b) => b.value)).toEqual(bytes);
		expect(got.every((b) => b.ok)).toBe(true);
	});

	it('flags a missing stop bit', () => {
		const got = read(new UartDecoder(9600), [[1000, 0]]);
		expect(got).toMatchObject([{ value: 0, ok: false }]);
	});

	it('ignores its own transmission', () => {
		const decoder = new UartDecoder(9600);
		decoder.restart(1e6);
		expect(read(decoder, edgesOf([0x55], 9600))).toEqual([]);
	});
});

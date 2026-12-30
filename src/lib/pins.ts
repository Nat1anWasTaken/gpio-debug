/** What the server and the page both know about a pin. */

export const GPIOS = Array.from({ length: 28 }, (_, i) => i);

/** ID_SD and ID_SC, which identify a HAT at boot: pigpio reads them but refuses to change them. */
export const isReserved = (gpio: number) => gpio <= 1;

/** BCM GPIO number to its position on the 40-pin header. */
export const HEADER_PIN: Record<number, number> = {
	0: 27, 1: 28, 2: 3, 3: 5, 4: 7, 5: 29, 6: 31, 7: 26, 8: 24, 9: 21, 10: 19, 11: 23, 12: 32,
	13: 33, 14: 8, 15: 10, 16: 36, 17: 11, 18: 12, 19: 35, 20: 38, 21: 40, 22: 15, 23: 16, 24: 18,
	25: 22, 26: 37, 27: 13
};

export type Pull = 'off' | 'up' | 'down';

export type PinConfig =
	| { mode: 'input'; pull: Pull }
	/** `bitRate` clocks raw bytes out, most significant bit first. */
	| { mode: 'output'; bitRate: number }
	/** `duty` in percent. */
	| { mode: 'pwm'; frequency: number; duty: number }
	/** 8N1. `rx` null: this one pin listens, and drives the line only while it sends. */
	| { mode: 'uart'; baud: number; rx: number | null };

export type Mode = PinConfig['mode'];

export const DEFAULT_CONFIG: { [M in Mode]: Extract<PinConfig, { mode: M }> } = {
	input: { mode: 'input', pull: 'off' },
	output: { mode: 'output', bitRate: 1000 },
	pwm: { mode: 'pwm', frequency: 800, duty: 0 },
	uart: { mode: 'uart', baud: 9600, rx: null }
};

/** The exact frequencies pigpio can make at its default 5 µs sample rate. */
export const PWM_FREQUENCIES = [
	10, 20, 40, 50, 80, 100, 160, 200, 250, 320, 400, 500, 800, 1000, 1600, 2000, 4000, 8000
];
export const COMMON_BAUDS = [300, 1200, 2400, 4800, 9600, 19200, 38400, 57600];
/** Above the top, a bit is too few 5 µs samples to be read back reliably. */
export const BAUD_RANGE = { min: 50, max: 57_600 };
export const MAX_BIT_RATE = 100_000;
export const MAX_SEND_BYTES = { output: 512, uart: 4096 };
export const MAX_SEND_SECONDS = 60;

export interface PinState {
	gpio: number;
	level: 0 | 1;
	/** The SoC's function select: 0 input, 1 output, else an alternate function. */
	func: number;
	config: PinConfig | null;
	/** The UART pin this one receives for. */
	owner: number | null;
	sending: boolean;
	/** The kernel driver holding the pin, such as `spi0 CS0`. */
	usedBy: string | null;
}

/** Time in µs, then the level from then on. */
export type Edge = [t: number, level: 0 | 1];

export interface LogEntry {
	t: number;
	end: number;
	dir: 'rx' | 'tx';
	bytes: number[];
	/** Bytes whose stop bit was missing: wrong baud rate, or noise. */
	errors: number;
}

export interface Batch {
	now: number;
	edges: Edge[];
	log: LogEntry[];
	/** Edges left out because the pin changed faster than a page can follow. */
	dropped: number;
}

export type PinAction =
	| { type: 'configure'; config: PinConfig }
	| { type: 'write'; level: 0 | 1 }
	| { type: 'send'; bytes: number[] }
	| { type: 'stop' }
	| { type: 'release' };

const MERGE_GAP_US = 50_000;
const MERGE_MAX_BYTES = 256;

/** Adds entries to a log, joining received bytes that follow each other closely into one row. */
export function mergeLog(log: LogEntry[], added: LogEntry[], keep = 500): LogEntry[] {
	const out = [...log];
	for (const entry of added) {
		const last = out.at(-1);
		if (
			last?.dir === 'rx' &&
			entry.dir === 'rx' &&
			entry.t - last.end < MERGE_GAP_US &&
			last.bytes.length + entry.bytes.length <= MERGE_MAX_BYTES
		) {
			out[out.length - 1] = {
				...last,
				end: entry.end,
				bytes: [...last.bytes, ...entry.bytes],
				errors: last.errors + entry.errors
			};
		} else out.push(entry);
	}
	return out.slice(-keep);
}

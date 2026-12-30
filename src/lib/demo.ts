import {
	GPIOS,
	MAX_SEND_BYTES,
	MAX_SEND_SECONDS,
	isReserved,
	mergeLog,
	type Batch,
	type Edge,
	type LogEntry,
	type PinAction,
	type PinConfig,
	type PinState
} from './pins';

const TICK_MS = 50;
const POLL_US = 200_000;
const KEEP_EDGES = 20_000;
/** How much of the past is made up when the demo starts, or after the page has slept. */
const HISTORY_US = 10e6;

/** What each pin is doing when the demo opens. GPIO7 and 8 stay free, GPIO15 receives for 14. */
const START: Record<number, PinConfig> = {
	2: { mode: 'input', pull: 'up' },
	3: { mode: 'input', pull: 'off' },
	4: { mode: 'input', pull: 'up' },
	5: { mode: 'input', pull: 'off' },
	6: { mode: 'input', pull: 'up' },
	9: { mode: 'output', bitRate: 1000 },
	10: { mode: 'output', bitRate: 10_000 },
	11: { mode: 'output', bitRate: 100 },
	12: { mode: 'pwm', frequency: 800, duty: 25 },
	13: { mode: 'pwm', frequency: 50, duty: 7.5 },
	14: { mode: 'uart', baud: 9600, rx: 15 },
	16: { mode: 'output', bitRate: 1000 },
	17: { mode: 'output', bitRate: 1000 },
	18: { mode: 'pwm', frequency: 1000, duty: 50 },
	19: { mode: 'pwm', frequency: 8000, duty: 90 },
	20: { mode: 'uart', baud: 1200, rx: null },
	21: { mode: 'uart', baud: 57_600, rx: null },
	22: { mode: 'input', pull: 'up' },
	23: { mode: 'input', pull: 'down' },
	24: { mode: 'input', pull: 'down' },
	25: { mode: 'output', bitRate: 1000 },
	26: { mode: 'uart', baud: 9600, rx: null },
	27: { mode: 'input', pull: 'down' }
};
const USED_BY: Record<number, string> = { 7: 'spi0 CS1', 8: 'spi0 CS0' };

const text = (s: string) => [...new TextEncoder().encode(s)];
const between = (low: number, high: number) => low + Math.random() * (high - low);

/** Bytes on their way over a line: the next one starts at `t`. */
interface Transfer {
	bytes: number[];
	sent: number;
	t: number;
}

class DemoPin {
	/** The level now; `level` is only sampled from it now and then, as on the Pi. */
	line: 0 | 1;
	level: 0 | 1;
	func = 0;
	config: PinConfig | null = null;
	owner: number | null = null;
	edges: Edge[] = [];
	log: LogEntry[] = [];
	/** What is still to happen, oldest first. */
	edgeQueue: Edge[] = [];
	logQueue: LogEntry[] = [];
	tx: Transfer | null = null;
	/** The bit rate and idle level of the raw bits being sent. */
	raw: { bitRate: number; idle: 0 | 1 } = { bitRate: 1000, idle: 0 };
	rx: Transfer | null = null;
	/** When whatever is wired to the pin next does something. */
	nextAt = 0;

	constructor(readonly gpio: number) {
		this.line = this.level = gpio <= 8 ? 1 : 0;
	}

	get state(): PinState {
		const { gpio, level, func, config, owner } = this;
		const usedBy = USED_BY[gpio] ?? null;
		return { gpio, level, func, config, owner, sending: this.tx !== null, usedBy };
	}

	/** The level once everything queued has happened. */
	get finalLevel(): 0 | 1 {
		return this.edgeQueue.at(-1)?.[1] ?? this.line;
	}

	/** Has the line go to a level at `t`, if it will not be there already. */
	put(t: number, level: 0 | 1) {
		if (level !== this.finalLevel) this.edgeQueue.push([t, level]);
	}

	/** Drops what was to happen after `t` and holds the line at a level from then. */
	hold(t: number, level: 0 | 1) {
		this.edgeQueue = this.edgeQueue.filter(([at]) => at <= t);
		this.put(Math.round(t), level);
	}

	restart(t: number, level: 0 | 1) {
		this.line = level;
		this.edges = [[t, level]];
		this.log = [];
		this.edgeQueue = [];
		this.logQueue = [];
		this.tx = null;
		this.rx = null;
		this.nextAt = t + between(0.3e6, 1e6);
	}
}

/** A made-up Pi inside the page: it answers `Live` as the server would. */
export class Demo {
	#pins = GPIOS.map((gpio) => new DemoPin(gpio));
	#polledAt = -Infinity;
	#messages = 0;

	constructor() {
		const start = this.#now() - HISTORY_US;
		for (const [gpio, config] of Object.entries(START)) {
			const pin = this.#pins[Number(gpio)];
			this.#configure(pin, config, start);
			if (config.mode === 'output') this.#send(pin, text('Hello'), start + 5e6);
			if (config.mode === 'uart' && config.rx !== null) this.#send(pin, text('Hello'), start);
		}
		this.#advance();
	}

	/** Sends every pin's state and one pin's history, then what changes, until told to stop. */
	follow(
		gpio: number | null,
		on: {
			pins(pins: PinState[]): void;
			snapshot(batch: Batch): void;
			batch(batch: Batch): void;
		}
	): () => void {
		const pin = gpio === null ? null : this.#pins[gpio];
		this.#advance();
		let sent = '';
		const sendPins = () => {
			const pins = this.#pins.map((p) => p.state);
			const now = JSON.stringify(pins);
			if (now !== sent) on.pins(pins);
			sent = now;
		};
		// A restarted history is a new array, which tells it from one that only grew.
		let edges: Edge[] | null = null;
		const sendPin = (fresh: { edges: Edge[]; log: LogEntry[] } | undefined) => {
			if (!pin) return;
			const now = this.#now();
			if (pin.edges !== edges || !fresh)
				on.snapshot({ now, edges: pin.edges, log: pin.log, dropped: 0 });
			else on.batch({ now, ...fresh, dropped: 0 });
			edges = pin.edges;
		};
		sendPins();
		sendPin(undefined);
		const timer = setInterval(() => {
			const fresh = this.#advance();
			sendPins();
			if (pin) sendPin(fresh.get(pin));
		}, TICK_MS);
		return () => clearInterval(timer);
	}

	/** Throws, with a message for the user, when the pin cannot do it. */
	act(gpio: number, action: PinAction) {
		const now = this.#now();
		const pin = this.#pins[gpio];
		if (action.type === 'stop') {
			if (pin.tx) this.#endSend(pin, now);
			return;
		}
		if (isReserved(gpio)) throw new Error(`GPIO${gpio} is reserved for identifying HATs`);
		if (pin.owner !== null) throw new Error(`GPIO${gpio} is receiving for GPIO${pin.owner}`);
		if (action.type === 'configure') return this.#configure(pin, action.config, now);
		if (pin.tx) throw new Error(`GPIO${gpio} is still sending`);
		if (action.type === 'release') return this.#release(pin, now);
		if (action.type === 'write') {
			if (pin.config?.mode !== 'output') throw new Error('Set the pin to Output first');
			pin.put(now, action.level);
			this.#polledAt = -Infinity;
			return;
		}
		const busy = this.#pins.find((p) => p.tx);
		if (busy) throw new Error(`GPIO${busy.gpio} is still sending`);
		this.#send(pin, action.bytes, now);
	}

	#now = () => Math.round(performance.now() * 1000);

	#configure(pin: DemoPin, config: PinConfig, now: number) {
		const before = pin.config;
		if (pin.tx) {
			const sameUart =
				before?.mode === 'uart' && config.mode === 'uart' && before.rx === config.rx;
			if (!sameUart && !(before?.mode === 'output' && config.mode === 'output'))
				throw new Error(`GPIO${pin.gpio} is still sending`);
			pin.config = config;
			return;
		}
		const partner = before?.mode === 'uart' ? before.rx : null;
		const nextPartner = config.mode === 'uart' ? config.rx : null;
		if (nextPartner !== null && nextPartner !== partner) {
			const rx = this.#pins[nextPartner];
			if (rx.config || rx.owner !== null)
				throw new Error(`GPIO${nextPartner} is already in use here`);
		}
		if (partner !== null && partner !== nextPartner) this.#release(this.#pins[partner], now);

		pin.config = config;
		pin.func = config.mode === 'input' || (config.mode === 'uart' && config.rx === null) ? 0 : 1;
		if (before?.mode !== config.mode) {
			const level =
				config.mode === 'input'
					? idleLevel(pin.gpio, config.pull)
					: config.mode === 'uart'
						? 1
						: before?.mode === 'pwm'
							? 0
							: pin.finalLevel;
			pin.restart(now, level);
		} else if (config.mode === 'input') pin.hold(now, idleLevel(pin.gpio, config.pull));
		if (nextPartner !== partner) {
			// Whatever was arriving was arriving on another pin.
			pin.rx = null;
			pin.logQueue = [];
			pin.hold(now, 1);
			if (nextPartner !== null) {
				this.#pins[nextPartner].restart(now, 1);
				this.#pins[nextPartner].owner = pin.gpio;
			}
		}
	}

	#release(pin: DemoPin, now: number) {
		if (pin.config?.mode === 'uart' && pin.config.rx !== null)
			this.#release(this.#pins[pin.config.rx], now);
		pin.config = null;
		pin.owner = null;
		pin.func = 0;
		pin.restart(now, pin.gpio <= 8 ? 1 : 0);
	}

	#send(pin: DemoPin, bytes: number[], now: number) {
		const { config } = pin;
		if (config?.mode !== 'output' && config?.mode !== 'uart')
			throw new Error('Set the pin to Output or UART first');
		if (!bytes.length) throw new Error('Nothing to send');
		const most = MAX_SEND_BYTES[config.mode];
		if (bytes.length > most) throw new Error(`At most ${most} bytes at a time`);
		const seconds =
			config.mode === 'uart'
				? (bytes.length * 10) / config.baud
				: (bytes.length * 8) / config.bitRate;
		if (seconds > MAX_SEND_SECONDS)
			throw new Error(`That would take ${Math.round(seconds)} s; use a higher rate`);

		if (config.mode === 'output') pin.raw = { bitRate: config.bitRate, idle: pin.finalLevel };
		else if (config.rx === null) {
			// On one pin, sending talks over whatever was arriving.
			pin.rx = null;
			pin.logQueue = pin.logQueue.filter((entry) => entry.end <= now);
			pin.hold(now, 1);
		}
		pin.tx = { bytes, sent: 0, t: now };
		pin.logQueue.push({ t: now, end: now, dir: 'tx', bytes, errors: 0 });
	}

	#endSend(pin: DemoPin, t: number) {
		const { tx } = pin;
		pin.tx = null;
		if (pin.config?.mode !== 'uart') return pin.hold(t, pin.raw.idle);
		pin.hold(t, 1);
		// The device at the other end says it all back.
		const heard = tx!.bytes.slice(0, Math.min(tx!.sent, 256));
		if (heard.length && !pin.rx) pin.rx = { bytes: heard, sent: 0, t: t + 60_000 };
	}

	/** Runs every pin up to now; returns what happened on each. */
	#advance() {
		const now = this.#now();
		const fresh = new Map<DemoPin, { edges: Edge[]; log: LogEntry[] }>();
		for (const pin of this.#pins) this.#runPin(pin, now);
		for (const pin of this.#pins) {
			const edges = takeUntil(pin.edgeQueue, now, ([t]) => t);
			const log = takeUntil(pin.logQueue, now, (entry) => entry.end);
			if (edges.length) {
				pin.line = edges.at(-1)![1];
				pin.edges.push(...edges);
				if (pin.edges.length > KEEP_EDGES) pin.edges.splice(0, KEEP_EDGES / 2);
			}
			if (log.length) pin.log = mergeLog(pin.log, log);
			fresh.set(pin, { edges, log });
		}
		if (now - this.#polledAt >= POLL_US) {
			this.#polledAt = now;
			for (const pin of this.#pins)
				pin.level =
					pin.config?.mode === 'pwm'
						? Math.random() * 100 < pin.config.duty
							? 1
							: 0
						: pin.line;
		}
		return fresh;
	}

	#runPin(pin: DemoPin, now: number) {
		const { config } = pin;
		while (pin.tx && pin.tx.t <= now) {
			const { tx } = pin;
			if (tx.sent === tx.bytes.length) this.#endSend(pin, tx.t);
			else if (config?.mode === 'uart') putUartByte(pin, tx, config.baud);
			else {
				const byte = tx.bytes[tx.sent++];
				const bit = 1e6 / pin.raw.bitRate;
				for (let i = 0; i < 8; i++)
					pin.put(Math.round(tx.t + i * bit), ((byte >> (7 - i)) & 1) as 0 | 1);
				tx.t += 8 * bit;
			}
		}

		if (pin.nextAt < now - 2 * HISTORY_US) pin.nextAt = now - HISTORY_US;
		if (config?.mode === 'input') {
			while (pin.nextAt <= now) pin.nextAt = putSignal(pin, pin.nextAt, config.pull);
		} else if (config?.mode === 'uart') {
			const listener = config.rx === null ? pin : this.#pins[config.rx];
			while (true) {
				if (!pin.rx) {
					if (pin.nextAt > now || (pin.tx && listener === pin)) break;
					pin.rx = { bytes: this.#message(), sent: 0, t: pin.nextAt };
				}
				const { rx } = pin;
				if (rx.t > now) break;
				if (rx.sent === rx.bytes.length) {
					pin.rx = null;
					pin.nextAt = rx.t + between(1.5e6, 3e6);
					continue;
				}
				const { t } = rx;
				const value = putUartByte(listener, rx, config.baud);
				pin.logQueue.push({ t, end: rx.t, dir: 'rx', bytes: [value], errors: 0 });
			}
		}
	}

	#message(): number[] {
		const n = this.#messages++;
		const lines = [
			`temp=${between(21, 25).toFixed(1)} hum=${between(45, 55).toFixed(0)}\r\n`,
			`seq=${n} status=ok\r\n`,
			`adc=${Math.round(between(0, 4095))}\r\n`
		];
		return text(lines[n % lines.length]);
	}
}

/** Puts a transfer's next byte on the line as 8N1, and moves the transfer past it. */
function putUartByte(pin: DemoPin, transfer: Transfer, baud: number): number {
	const byte = transfer.bytes[transfer.sent++];
	const bit = 1e6 / baud;
	const frame = (byte << 1) | 0x200;
	for (let i = 0; i < 10; i++)
		pin.put(Math.round(transfer.t + i * bit), ((frame >> i) & 1) as 0 | 1);
	transfer.t += 10 * bit;
	return byte;
}

function takeUntil<T>(queue: T[], now: number, time: (item: T) => number): T[] {
	const later = queue.findIndex((item) => time(item) > now);
	return queue.splice(0, later < 0 ? queue.length : later);
}

// What is wired to an input goes by its number: a button, a steady pulse, a sensor that answers
// in bursts, or a motion detector.
const idleLevel = (gpio: number, pull: string): 0 | 1 =>
	gpio % 4 === 2 || (gpio % 4 === 0 && pull === 'up') ? 1 : 0;

/** Queues an input's next activity from `t`; returns when the one after starts. */
function putSignal(pin: DemoPin, t: number, pull: string): number {
	const idle = idleLevel(pin.gpio, pull);
	const active = idle ? 0 : 1;
	const pulse = (at: number, width: number) => {
		pin.put(Math.round(at), active);
		pin.put(Math.round(at + width), idle);
		return at + width;
	};
	switch (pin.gpio % 4) {
		case 0: {
			// The contacts bounce before they close.
			for (let i = 0; i < 3; i++) t = pulse(t, between(80, 400)) + between(80, 400);
			return pulse(t, between(80e3, 400e3)) + between(0.6e6, 2.5e6);
		}
		case 1:
			return pulse(t, 250e3) + 250e3;
		case 2: {
			// Forty bits, each a gap and then a short or a long high.
			for (let i = 0; i <= 40; i++) t = pulse(t, 50) + (Math.random() < 0.5 ? 26 : 70);
			return t + 2e6;
		}
		default:
			return pulse(t, between(1e6, 3e6)) + between(1e6, 4e6);
	}
}

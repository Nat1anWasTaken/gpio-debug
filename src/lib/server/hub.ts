import { execFile } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import {
	BAUD_RANGE,
	GPIOS,
	MAX_BIT_RATE,
	MAX_SEND_BYTES,
	MAX_SEND_SECONDS,
	PWM_FREQUENCIES,
	isReserved,
	mergeLog,
	type Batch,
	type Edge,
	type LogEntry,
	type PinConfig,
	type PinState
} from '#lib/pins.ts';
import { CMD, Pigpio } from './pigpio';
import { UartDecoder, type DecodedByte } from './uart';

const FLUSH_MS = 50;
const HEARTBEAT_MS = 500;
const KEEP_EDGES = 20_000;
const MAX_EDGES_PER_BATCH = 2_000;
/** Notifications trail the clock by a few ms, so bytes are only closed this far behind it. */
const SETTLE_US = 20_000;
/** UART goes out in pieces this long, so a new baud rate takes hold soon. */
const UART_CHUNK_MS = 200;
const UART_CHUNK_BYTES = 256;
const PWM_RANGE = 1000;
const PULL = { off: 0, down: 1, up: 2 } as const;

/** A request the pin cannot meet; the message is shown to the user. */
export class PinError extends Error {}

export interface Subscriber {
	gpio: number | null;
	send(event: string, data: unknown): void;
}

class Pin {
	level: 0 | 1 = 0;
	func = 0;
	config: PinConfig | null = null;
	owner: number | null = null;
	sending = false;
	usedBy: string | null = null;
	/** How the pin was before this tool touched it. */
	original: { func: number; level: 0 | 1 } | null = null;
	edges: Edge[] = [];
	log: LogEntry[] = [];
	newEdges: Edge[] = [];
	newLog: LogEntry[] = [];
	dropped = 0;
	decoder: UartDecoder | null = null;
	/** Where decoded bytes go: this pin, or the UART pin it receives for. */
	decodeTo: Pin = this;

	constructor(readonly gpio: number) {}

	get state(): PinState {
		const { gpio, level, func, config, owner, sending, usedBy } = this;
		return { gpio, level, func, config, owner, sending, usedBy };
	}

	/** Its level changes are streamed. PWM is not: it would only be a flood of known edges. */
	get watched() {
		return this.owner !== null || (this.config !== null && this.config.mode !== 'pwm');
	}

	addEdge(edge: Edge) {
		this.edges.push(edge);
		if (this.edges.length > KEEP_EDGES) this.edges = this.edges.slice(-KEEP_EDGES / 2);
		this.newEdges.push(edge);
		if (this.newEdges.length > MAX_EDGES_PER_BATCH) {
			this.newEdges.shift();
			this.dropped++;
		}
	}

	addLog(entry: LogEntry) {
		this.log = mergeLog(this.log, [entry]);
		this.newLog = mergeLog(this.newLog, [entry]);
	}

	decoded(byte: DecodedByte | null) {
		if (!byte) return;
		const { t, end, value, ok } = byte;
		this.decodeTo.addLog({ t, end, dir: 'rx', bytes: [value], errors: ok ? 0 : 1 });
	}

	clearHistory() {
		this.edges = [];
		this.log = [];
		this.newEdges = [];
		this.newLog = [];
		this.dropped = 0;
	}
}

class Hub {
	#pins = GPIOS.map((gpio) => new Pin(gpio));
	#subscribers = new Set<Subscriber>();
	#pigpio: Pigpio | null = null;
	#levels = 0;
	/** The pins pigpio is streaming. */
	#mask = 0;
	#lastTick: number | null = null;
	#now = 0;
	#sentState = '';
	#sentAt = 0;
	#queue: Promise<unknown> = Promise.resolve();
	#stopRequested = false;
	#closing = false;

	constructor() {
		void this.#connect();
		void this.#loop(FLUSH_MS, () => this.#flush());
		void this.#loop(200, () => this.#pollLevels());
		void this.#loop(2000, () => this.#pollFunctions());
	}

	subscribe(subscriber: Subscriber): () => void {
		this.#subscribers.add(subscriber);
		subscriber.send('pins', this.#state());
		if (subscriber.gpio !== null) this.#sendHistory(subscriber, this.#pins[subscriber.gpio]);
		return () => this.#subscribers.delete(subscriber);
	}

	/** Everything kept for a pin but what the next batch brings anyway. */
	#sendHistory(subscriber: Subscriber, { edges, log, newEdges, newLog }: Pin) {
		subscriber.send('snapshot', {
			now: this.#now,
			edges: edges.slice(0, edges.length - newEdges.length),
			log: newLog.length ? log.slice(0, -newLog.length) : log,
			dropped: 0
		} satisfies Batch);
	}

	#restartHistory(pin: Pin) {
		pin.clearHistory();
		for (const subscriber of this.#subscribers)
			if (subscriber.gpio === pin.gpio) this.#sendHistory(subscriber, pin);
	}

	configure(gpio: number, config: PinConfig) {
		return this.#serial(async (pigpio) => {
			if (this.#pins[gpio].sending) return this.#changeRate(gpio, config);
			const pin = this.#free(gpio);
			this.#check(gpio, config);
			await this.#remember(pin, pigpio);
			const before = pin.config;
			const partner = before?.mode === 'uart' ? before.rx : null;
			const nextPartner = config.mode === 'uart' ? config.rx : null;
			if (partner !== null && partner !== nextPartner) await this.#restore(this.#pins[partner]);

			pin.decoder = null;
			if (config.mode === 'input') {
				await pigpio.run(CMD.MODES, gpio, 0);
				await pigpio.run(CMD.PUD, gpio, PULL[config.pull]);
			} else if (config.mode === 'output') {
				// Keeps the level the pin already has, so choosing the mode moves nothing.
				if (before?.mode !== 'output') {
					const level = before?.mode === 'pwm' ? 0 : await pigpio.run(CMD.READ, gpio);
					await pigpio.run(CMD.WRITE, gpio, level);
				}
			} else if (config.mode === 'pwm') {
				await pigpio.run(CMD.PRS, gpio, PWM_RANGE);
				await pigpio.run(CMD.PFS, gpio, config.frequency);
				await pigpio.run(CMD.PWM, gpio, Math.round((config.duty / 100) * PWM_RANGE));
			} else {
				const listener = config.rx === null ? pin : this.#pins[config.rx];
				if (config.rx !== null) {
					await this.#remember(listener, pigpio);
					await pigpio.run(CMD.WRITE, gpio, 1);
					listener.owner = gpio;
				}
				await pigpio.run(CMD.MODES, listener.gpio, 0);
				await pigpio.run(CMD.PUD, listener.gpio, PULL.up);
				listener.decoder = new UartDecoder(config.baud);
				listener.decodeTo = pin;
			}
			if (before?.mode !== config.mode) this.#restartHistory(pin);
			pin.config = config;
			await this.#watch(pigpio);
			await this.#pollFunctions();
		});
	}

	/** While sending, only the rate may change: UART's from its next piece, raw bits' next time. */
	#changeRate(gpio: number, config: PinConfig) {
		const pin = this.#pins[gpio];
		const before = pin.config;
		const sameUart =
			before?.mode === 'uart' && config.mode === 'uart' && before.rx === config.rx;
		if (!sameUart && !(before?.mode === 'output' && config.mode === 'output'))
			throw new PinError(`GPIO${gpio} is still sending`);
		this.#check(gpio, config);
		pin.config = config;
		if (config.mode === 'uart')
			this.#pins[config.rx ?? gpio].decoder = new UartDecoder(config.baud);
	}

	write(gpio: number, level: 0 | 1) {
		return this.#serial(async (pigpio) => {
			const pin = this.#free(gpio);
			if (pin.config?.mode !== 'output') throw new PinError('Set the pin to Output first');
			await pigpio.run(CMD.WRITE, gpio, level);
		});
	}

	/** Starts sending and returns; the pin's `sending` says when it is over. */
	send(gpio: number, bytes: number[]) {
		return this.#serial(async (pigpio) => {
			const pin = this.#free(gpio);
			const busy = this.#pins.find((p) => p.sending);
			if (busy) throw new PinError(`GPIO${busy.gpio} is still sending`);
			const config = pin.config;
			if (config?.mode !== 'output' && config?.mode !== 'uart')
				throw new PinError('Set the pin to Output or UART first');
			if (!bytes.length) throw new PinError('Nothing to send');
			const most = MAX_SEND_BYTES[config.mode];
			if (bytes.length > most) throw new PinError(`At most ${most} bytes at a time`);
			const seconds =
				config.mode === 'uart'
					? (bytes.length * 10) / config.baud
					: (bytes.length * 8) / config.bitRate;
			if (seconds > MAX_SEND_SECONDS)
				throw new PinError(`That would take ${Math.round(seconds)} s; use a higher rate`);

			pin.sending = true;
			this.#stopRequested = false;
			pin.addLog({ t: this.#now, end: this.#now, dir: 'tx', bytes, errors: 0 });
			const sent =
				config.mode === 'uart'
					? this.#sendUart(pigpio, pin, bytes, config.rx === null)
					: this.#sendBits(pigpio, pin, bytes, config.bitRate);
			void sent
				.catch((error) => console.error(`GPIO${gpio}: sending failed:`, error))
				.finally(() => (pin.sending = false))
				.then(() => this.#pollFunctions())
				.catch(() => {});
		});
	}

	async stop(gpio: number) {
		if (!this.#pins[gpio].sending) return;
		this.#stopRequested = true;
		await this.#pigpio?.run(CMD.WVHLT);
	}

	release(gpio: number) {
		return this.#serial(async (pigpio) => {
			const pin = this.#free(gpio);
			if (pin.config?.mode === 'uart' && pin.config.rx !== null)
				await this.#restore(this.#pins[pin.config.rx]);
			await this.#restore(pin);
			await this.#watch(pigpio);
			await this.#pollFunctions();
		});
	}

	/** Puts every pin back as it was: a stopped server must not leave outputs driven. */
	async close() {
		this.#closing = true;
		await this.#pigpio?.run(CMD.WVHLT).catch(() => {});
		for (const pin of this.#pins) await this.#restore(pin).catch(() => {});
	}

	#free(gpio: number): Pin {
		const pin = this.#pins[gpio];
		if (isReserved(gpio)) throw new PinError(`GPIO${gpio} is reserved for identifying HATs`);
		if (pin.owner !== null) throw new PinError(`GPIO${gpio} is receiving for GPIO${pin.owner}`);
		if (pin.sending) throw new PinError(`GPIO${gpio} is still sending`);
		return pin;
	}

	#check(gpio: number, config: PinConfig) {
		const within = (n: number, low: number, high: number) =>
			Number.isFinite(n) && n >= low && n <= high;
		const wrong = (what: string) => new PinError(`${what} is out of range`);
		if (config.mode === 'input' && !(config.pull in PULL)) throw wrong('The pull');
		if (config.mode === 'output' && !within(config.bitRate, 1, MAX_BIT_RATE))
			throw wrong('The bit rate');
		if (config.mode === 'pwm') {
			if (!PWM_FREQUENCIES.includes(config.frequency)) throw wrong('The frequency');
			if (!within(config.duty, 0, 100)) throw wrong('The duty cycle');
		}
		if (config.mode === 'uart') {
			const { min, max } = BAUD_RANGE;
			if (!Number.isInteger(config.baud) || !within(config.baud, min, max))
				throw new PinError(`The baud rate goes from ${min} to ${max}`);
			if (config.rx === null) return;
			const rx = this.#pins[config.rx];
			if (!rx || config.rx === gpio || isReserved(config.rx)) throw wrong('The receiving pin');
			if (rx.config || (rx.owner !== null && rx.owner !== gpio))
				throw new PinError(`GPIO${config.rx} is already in use here`);
		}
	}

	async #remember(pin: Pin, pigpio: Pigpio) {
		if (pin.original) return;
		const func = await pigpio.run(CMD.MODEG, pin.gpio);
		const level = (await pigpio.run(CMD.READ, pin.gpio)) as 0 | 1;
		pin.original = { func, level };
	}

	async #restore(pin: Pin) {
		const { original, gpio } = pin;
		if (!original || !this.#pigpio) return;
		if (original.func === 1) await this.#pigpio.run(CMD.WRITE, gpio, original.level);
		else await this.#pigpio.run(CMD.MODES, gpio, original.func);
		// The pull cannot be read back on this chip, so this is its power-on default.
		await this.#pigpio.run(CMD.PUD, gpio, gpio <= 8 ? PULL.up : PULL.down);
		this.#forget(pin);
	}

	#forget(pin: Pin) {
		pin.original = null;
		pin.config = null;
		pin.owner = null;
		pin.decoder = null;
		pin.decodeTo = pin;
		this.#restartHistory(pin);
	}

	async #sendUart(pigpio: Pigpio, pin: Pin, bytes: number[], shared: boolean) {
		const baudNow = () => (pin.config?.mode === 'uart' ? pin.config.baud : 9600);
		await pigpio.run(CMD.WRITE, pin.gpio, 1);
		// Whoever listens needs the line idle for a character before the first start bit.
		if (shared) await sleep(Math.ceil(10_000 / baudNow()) + 1);
		try {
			for (let i = 0; i < bytes.length && !this.#stopRequested; ) {
				const baud = baudNow();
				const size = Math.ceil((UART_CHUNK_MS * baud) / 10_000);
				const chunk = bytes.slice(i, i + Math.min(UART_CHUNK_BYTES, size));
				i += chunk.length;
				const extension = Buffer.alloc(12 + chunk.length);
				extension.writeUInt32LE(8, 0); // data bits
				extension.writeUInt32LE(2, 4); // stop bits, in halves
				extension.writeUInt32LE(0, 8); // offset
				extension.set(chunk, 12);
				await pigpio.run(CMD.WVCLR);
				await pigpio.run(CMD.WVAS, pin.gpio, baud, extension);
				await this.#playWave(pigpio, (chunk.length * 10_000) / baud);
			}
		} finally {
			if (shared) {
				await pigpio.run(CMD.MODES, pin.gpio, 0);
				pin.decoder?.restart(this.#unwrap(await pigpio.run(CMD.TICK)));
			} else await pigpio.run(CMD.WRITE, pin.gpio, 1);
		}
	}

	async #sendBits(pigpio: Pigpio, pin: Pin, bytes: number[], bitRate: number) {
		const idle = await pigpio.run(CMD.READ, pin.gpio);
		const bits = bytes.flatMap((b) => [7, 6, 5, 4, 3, 2, 1, 0].map((i) => (b >> i) & 1));
		const pulses = Buffer.alloc((bits.length + 1) * 12);
		[...bits, idle].forEach((bit, i) => {
			const at = (n: number) => Math.round((n * 1e6) / bitRate);
			pulses.writeUInt32LE(bit ? 1 << pin.gpio : 0, i * 12);
			pulses.writeUInt32LE(bit ? 0 : 1 << pin.gpio, i * 12 + 4);
			// From rounded instants, not a rounded width, so the rate does not drift.
			pulses.writeUInt32LE(i < bits.length ? at(i + 1) - at(i) : 1, i * 12 + 8);
		});
		try {
			await pigpio.run(CMD.WVCLR);
			await pigpio.run(CMD.WVAG, 0, 0, pulses);
			await this.#playWave(pigpio, (bits.length * 1000) / bitRate);
		} finally {
			await pigpio.run(CMD.WRITE, pin.gpio, idle);
		}
	}

	async #playWave(pigpio: Pigpio, ms: number) {
		const wave = await pigpio.run(CMD.WVCRE);
		if (this.#stopRequested) return;
		await pigpio.run(CMD.WVTX, wave);
		const end = performance.now() + ms;
		while ((await pigpio.run(CMD.WVBSY)) && !this.#stopRequested)
			await sleep(Math.min(100, Math.max(1, end - performance.now())));
	}

	/** One change at a time, so two pages cannot interleave the steps of theirs. */
	#serial(task: (pigpio: Pigpio) => Promise<void> | void): Promise<void> {
		const run = this.#queue.then(() => {
			if (!this.#pigpio) throw new PinError('pigpiod is not running on the Pi');
			return task(this.#pigpio);
		});
		this.#queue = run.catch(() => {});
		return run;
	}

	async #connect() {
		while (!this.#closing) {
			try {
				this.#pigpio = await Pigpio.open(
					(tick, levels) => this.#report(tick, levels),
					() => {
						this.#pigpio = null;
						for (const pin of this.#pins) this.#forget(pin);
						this.#lastTick = null;
						this.#mask = 0;
						setTimeout(() => void this.#connect(), 1000);
					}
				);
				this.#levels = await this.#pigpio.run(CMD.BR1);
				await this.#pollFunctions();
				this.#readUsers();
				return;
			} catch {
				await sleep(2000);
			}
		}
	}

	/** Which pins a kernel driver holds. */
	#readUsers() {
		execFile('gpioinfo', ['gpiochip0'], (error, out) => {
			if (error) return;
			for (const [, line, user] of out.matchAll(/line\s+(\d+):\s+(?:"[^"]*"|unnamed)\s+"([^"]+)"/g)) {
				const pin = this.#pins[Number(line)];
				if (pin) pin.usedBy = user;
			}
		});
	}

	async #watch(pigpio: Pigpio) {
		const mask = this.#pins.reduce((m, p) => (p.watched ? m | (1 << p.gpio) : m), 0) >>> 0;
		const added = mask & ~this.#mask;
		const levels = await pigpio.run(CMD.BR1);
		const now = this.#unwrap(await pigpio.run(CMD.TICK));
		for (const pin of this.#pins) {
			if (!pin.watched || pin.edges.length) continue;
			// Where the trace starts from.
			pin.addEdge([now, ((levels >>> pin.gpio) & 1) as 0 | 1]);
		}
		// Only the pins added: a change on one already watched may still be on its way here, and
		// taking its new level now would hide it.
		this.#levels = ((this.#levels & ~added) | (levels & added)) >>> 0;
		this.#mask = mask;
		await pigpio.watch(mask);
	}

	#report(tick: number, levels: number) {
		const t = this.#unwrap(tick);
		const changed = (levels ^ this.#levels) >>> 0;
		this.#levels = levels;
		for (const pin of this.#pins) {
			if (!pin.watched || !((changed >>> pin.gpio) & 1)) continue;
			const level = ((levels >>> pin.gpio) & 1) as 0 | 1;
			pin.addEdge([t, level]);
			// A shared UART pin does not read back what it is sending itself.
			if (!(pin.sending && pin.decodeTo === pin)) pin.decoded(pin.decoder?.edge(t, level) ?? null);
		}
	}

	/** pigpio's clock is 32 bits of µs and wraps every 71 minutes; this one goes on. */
	#unwrap(tick: number): number {
		if (this.#lastTick === null) this.#lastTick = tick;
		const t = this.#now + ((tick - this.#lastTick) | 0);
		if (t > this.#now) {
			this.#now = t;
			this.#lastTick = tick;
		}
		return t;
	}

	async #flush() {
		if (!this.#pigpio) return this.#sendState();
		this.#unwrap(await this.#pigpio.run(CMD.TICK));
		for (const pin of this.#pins)
			if (!pin.sending) pin.decoded(pin.decoder?.advance(this.#now - SETTLE_US) ?? null);

		this.#sendState();
		const beat = performance.now() - this.#sentAt >= HEARTBEAT_MS;
		if (beat) this.#sentAt = performance.now();
		for (const subscriber of this.#subscribers) {
			if (subscriber.gpio === null) continue;
			const { newEdges, newLog, dropped } = this.#pins[subscriber.gpio];
			if (!beat && !newEdges.length && !newLog.length) continue;
			subscriber.send('batch', {
				now: this.#now,
				edges: newEdges,
				log: newLog,
				dropped
			} satisfies Batch);
		}
		for (const pin of this.#pins) {
			pin.newEdges = [];
			pin.newLog = [];
			pin.dropped = 0;
		}
	}

	#state() {
		return { connected: this.#pigpio !== null, pins: this.#pins.map((p) => p.state) };
	}

	#sendState() {
		const state = this.#state();
		const text = JSON.stringify(state);
		if (text === this.#sentState) return;
		this.#sentState = text;
		for (const subscriber of this.#subscribers) subscriber.send('pins', state);
	}

	async #pollLevels() {
		if (!this.#pigpio) return;
		const levels = await this.#pigpio.run(CMD.BR1);
		for (const pin of this.#pins) pin.level = ((levels >>> pin.gpio) & 1) as 0 | 1;
	}

	async #pollFunctions() {
		const pigpio = this.#pigpio;
		if (!pigpio) return;
		await Promise.all(
			this.#pins.map(async (pin) => (pin.func = await pigpio.run(CMD.MODEG, pin.gpio)))
		);
	}

	async #loop(ms: number, task: () => Promise<void> | void) {
		while (!this.#closing) {
			try {
				await task();
			} catch {
				/* pigpiod went away; #connect brings it back */
			}
			await sleep(ms);
		}
	}
}

let hub: Hub | null = null;

/** The one owner of the pins, made on first use so a build does not open sockets. */
export function getHub(): Hub {
	if (!hub) {
		hub = new Hub();
		process.once('sveltekit:shutdown', () => void hub?.close().finally(() => process.exit(0)));
	}
	return hub;
}

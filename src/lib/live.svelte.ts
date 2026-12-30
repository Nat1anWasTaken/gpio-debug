import { createContext } from 'svelte';
import { toast } from '@cerulean-works/ui';
import { Demo } from './demo';
import {
	mergeLog,
	type Batch,
	type Edge,
	type LogEntry,
	type PinAction,
	type PinState
} from './pins';

const KEEP_EDGES = 20_000;

/** The page's one connection to the Pi: every pin's state, and the open pin's history. */
export class Live {
	/** Null until the server first answers. */
	pins = $state.raw<PinState[] | null>(null);
	/** The browser reaches the server. */
	online = $state(true);
	/** The server reaches pigpiod. */
	connected = $state(true);
	log = $state.raw<LogEntry[]>([]);
	/** The latest edges, newest first, for the list. */
	recent = $state.raw<Edge[]>([]);
	dropped = $state(0);
	/** All edges kept, oldest first. The trace reads it every frame, so it is not reactive. */
	edges: Edge[] = [];

	#source: EventSource | null = null;
	/** Stands in for the Pi while the page is a demo; kept, so its pins stay as they were set. */
	#demo: Demo | null = null;
	#leaveDemo: (() => void) | null = null;
	#clock: { pi: number; page: number; wall: number } | null = null;

	/** Follows a pin, or only the states when null. */
	open(gpio: number | null, demo = false) {
		this.close();
		this.clear();
		if (demo) {
			this.online = true;
			this.connected = true;
			this.#demo ??= new Demo();
			this.#leaveDemo = this.#demo.follow(gpio, {
				pins: (pins) => (this.pins = pins),
				snapshot: (batch) => this.#restart(batch),
				batch: (batch) => this.#take(batch)
			});
			return;
		}
		this.#demo = null;
		const source = new EventSource(gpio === null ? '/api/stream' : `/api/stream?pin=${gpio}`);
		this.#source = source;
		source.onopen = () => (this.online = true);
		source.onerror = () => (this.online = false);
		source.addEventListener('pins', (e) => {
			const { pins, connected } = JSON.parse(e.data);
			this.pins = pins;
			this.connected = connected;
		});
		source.addEventListener('snapshot', (e) => this.#restart(JSON.parse(e.data)));
		source.addEventListener('batch', (e) => this.#take(JSON.parse(e.data)));
	}

	close() {
		this.#source?.close();
		this.#source = null;
		this.#leaveDemo?.();
		this.#leaveDemo = null;
	}

	clear() {
		// The last level stays, or the trace would not know what the pin is at.
		this.edges = this.edges.slice(-1);
		this.log = [];
		this.recent = [];
		this.dropped = 0;
	}

	#restart(snapshot: Batch) {
		this.edges = [];
		this.clear();
		this.#clock = null;
		this.#take(snapshot);
	}

	#take({ now, edges, log, dropped }: Batch) {
		const page = performance.now();
		this.#clock = { pi: now, page, wall: this.#clock?.wall ?? Date.now() - now / 1000 };
		if (edges.length) {
			this.edges.push(...edges);
			if (this.edges.length > KEEP_EDGES) this.edges = this.edges.slice(-KEEP_EDGES / 2);
			this.recent = this.edges.slice(-200).reverse();
		}
		if (log.length) this.log = mergeLog(this.log, log);
		this.dropped += dropped;
	}

	/** The Pi's clock now, in µs, run on between batches. */
	now(): number {
		if (!this.#clock) return 0;
		return this.#clock.pi + Math.min(1000, performance.now() - this.#clock.page) * 1000;
	}

	/** An instant on the Pi's clock as time of day. */
	time(t: number): string {
		const date = new Date((this.#clock?.wall ?? 0) + t / 1000);
		const two = (n: number) => String(n).padStart(2, '0');
		const ms = String(date.getMilliseconds()).padStart(3, '0');
		return `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}.${ms}`;
	}

	/** Asks the Pi to do something; says why when it will not. */
	async act(gpio: number, action: PinAction): Promise<boolean> {
		if (this.#demo) {
			try {
				this.#demo.act(gpio, action);
				return true;
			} catch (error) {
				toast.error((error as Error).message);
				return false;
			}
		}
		try {
			const response = await fetch(`/api/pins/${gpio}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(action)
			});
			if (response.ok) return true;
			toast.error((await response.json()).message);
		} catch {
			toast.error('The Pi did not answer');
		}
		return false;
	}
}

export const [getLive, setLive] = createContext<Live>();

/** A width in µs, in the unit it reads best in. */
export function duration(us: number): string {
	const [n, unit] = us < 1000 ? [us, 'µs'] : us < 1e6 ? [us / 1000, 'ms'] : [us / 1e6, 's'];
	return `${n < 10 ? n.toFixed(us < 1000 ? 0 : 2) : n < 100 ? n.toFixed(us < 1000 ? 0 : 1) : n.toFixed(0)} ${unit}`;
}

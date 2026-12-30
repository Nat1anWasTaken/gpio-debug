export interface DecodedByte {
	t: number;
	end: number;
	value: number;
	/** False when the stop bit was missing. */
	ok: boolean;
}

/** Turns a pin's edges into 8N1 bytes by sampling the middle of each bit. */
export class UartDecoder {
	readonly #bit: number;
	#level: 0 | 1;
	#ignoreUntil = -Infinity;
	#start: number | null = null;
	#sampled = 0;
	#value = 0;

	constructor(baud: number, level: 0 | 1 = 1) {
		this.#bit = 1e6 / baud;
		this.#level = level;
	}

	/** Forgets a half-read byte and ignores edges up to `t`: this pin's own transmission. */
	restart(t: number) {
		this.#ignoreUntil = t;
		this.#start = null;
		this.#level = 1;
	}

	edge(t: number, level: 0 | 1): DecodedByte | null {
		if (t <= this.#ignoreUntil) return null;
		const done = this.advance(t);
		if (this.#start === null && this.#level === 1 && level === 0) {
			this.#start = t;
			this.#sampled = 0;
			this.#value = 0;
		}
		this.#level = level;
		return done;
	}

	/** Samples up to `t` at the present level: a byte's last bits may bring no edge. */
	advance(t: number): DecodedByte | null {
		if (this.#start === null) return null;
		while (this.#sampled < 9) {
			const at = this.#start + (this.#sampled + 1.5) * this.#bit;
			if (at >= t) return null;
			if (this.#sampled < 8) this.#value |= this.#level << this.#sampled;
			this.#sampled++;
		}
		const byte = {
			t: this.#start,
			end: this.#start + 10 * this.#bit,
			value: this.#value,
			ok: this.#level === 1
		};
		this.#start = null;
		return byte;
	}
}

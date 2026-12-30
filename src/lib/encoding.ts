export const ENCODINGS = [
	{ value: 'utf-8', label: 'UTF-8' },
	{ value: 'ascii', label: 'ASCII' },
	{ value: 'latin1', label: 'Latin-1' },
	{ value: 'utf-16le', label: 'UTF-16 LE' },
	{ value: 'utf-16be', label: 'UTF-16 BE' },
	{ value: 'big5', label: 'Big5' },
	{ value: 'gbk', label: 'GBK' },
	{ value: 'shift_jis', label: 'Shift JIS' },
	{ value: 'euc-kr', label: 'EUC-KR' }
] as const;

export type Encoding = (typeof ENCODINGS)[number]['value'];

const tables = new Map<string, Map<string, number[]>>();

/**
 * Browsers decode the legacy encodings but only encode UTF-8, so the encoder is the decoder
 * run backwards over every one- and two-byte sequence.
 */
function reverseTable(encoding: string): Map<string, number[]> {
	const known = tables.get(encoding);
	if (known) return known;
	const table = new Map<string, number[]>();
	const decoder = new TextDecoder(encoding, { fatal: true });
	const add = (bytes: number[]) => {
		try {
			const text = decoder.decode(new Uint8Array(bytes));
			if ([...text].length === 1 && !table.has(text)) table.set(text, bytes);
		} catch {
			/* not a character in this encoding */
		}
	};
	for (let b = 0; b < 256; b++) add([b]);
	// Big5 below A1 is the Hong Kong extension; Shift JIS ED and EE repeat FA to FC.
	const first = encoding === 'big5' ? 0xa1 : 0x81;
	for (let lead = first; lead < 0xff; lead++) {
		if (encoding === 'shift_jis' && (lead === 0xed || lead === 0xee)) continue;
		for (let trail = 0x40; trail < 0xff; trail++) add([lead, trail]);
	}
	tables.set(encoding, table);
	return table;
}

/** Text as bytes. Throws, naming the character, when the encoding has no code for it. */
export function encode(text: string, encoding: Encoding): number[] {
	if (encoding === 'utf-8') return [...new TextEncoder().encode(text)];
	if (encoding === 'utf-16le' || encoding === 'utf-16be') {
		return Array.from({ length: text.length }, (_, i) => text.charCodeAt(i)).flatMap((unit) =>
			encoding === 'utf-16le' ? [unit & 0xff, unit >> 8] : [unit >> 8, unit & 0xff]
		);
	}
	const label = ENCODINGS.find((e) => e.value === encoding)!.label;
	return [...text].flatMap((char) => {
		const code = char.codePointAt(0)!;
		const bytes =
			encoding === 'ascii' || encoding === 'latin1'
				? code <= (encoding === 'ascii' ? 0x7f : 0xff)
					? [code]
					: undefined
				: reverseTable(encoding).get(char);
		if (!bytes) throw new Error(`${label} has no “${char}”`);
		return bytes;
	});
}

/** Bytes as text; what does not decode becomes �. */
export function decode(bytes: number[], encoding: Encoding): string {
	if (encoding === 'latin1') return String.fromCharCode(...bytes);
	if (encoding === 'ascii')
		return bytes.map((b) => (b < 0x80 ? String.fromCharCode(b) : '\ufffd')).join('');
	return new TextDecoder(encoding, { ignoreBOM: true }).decode(new Uint8Array(bytes));
}

/** Text with its control characters drawn, so a CR or a NUL can be seen. */
export function visible(text: string): string {
	return text.replace(/[\x00-\x1f\x7f]/g, (c) =>
		c === '\x7f' ? '\u2421' : String.fromCharCode(0x2400 + c.charCodeAt(0))
	);
}

/** `48 65`, `4865`, `0x48, 0x65` and `\x48\x65` all read as bytes. */
export function parseHex(text: string): number[] {
	const groups = text
		.replace(/0x|\\x/gi, ' ')
		.split(/[\s,;:]+/)
		.filter(Boolean);
	return groups.flatMap((group) => {
		const bad = group.match(/[^0-9a-f]/i);
		if (bad) throw new Error(`“${bad[0]}” is not a hex digit`);
		const even = group.length === 1 ? `0${group}` : group;
		if (even.length % 2) throw new Error(`“${group}” is half a byte short`);
		return even.match(/../g)!.map((h) => parseInt(h, 16));
	});
}

export const toHex = (bytes: number[]): string =>
	bytes.map((b) => b.toString(16).padStart(2, '0')).join(' ');

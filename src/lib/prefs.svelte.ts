import type { Encoding } from './encoding';

const KEY = 'gpio-debug-sender';

const DEFAULTS = {
	format: 'text' as 'text' | 'hex',
	encoding: 'utf-8' as Encoding,
	ending: 'none' as 'none' | 'lf' | 'cr' | 'crlf'
};

function read(): typeof DEFAULTS {
	try {
		return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
	} catch {
		return DEFAULTS;
	}
}

/** How text becomes bytes and back: one choice for every pin, kept between visits. */
export const prefs = $state(read());

export function keepPrefs() {
	localStorage.setItem(KEY, JSON.stringify(prefs));
}

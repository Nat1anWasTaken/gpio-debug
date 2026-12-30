import { describe, expect, it } from 'vitest';
import { ENCODINGS, decode, encode, parseHex, toHex, visible } from './encoding';

describe('encoding', () => {
	it('round-trips ASCII in every encoding', () => {
		for (const { value } of ENCODINGS) expect(decode(encode('Hi 5~', value), value)).toBe('Hi 5~');
	});
	it('knows the legacy codes', () => {
		expect(toHex(encode('中文', 'big5'))).toBe('a4 a4 a4 e5');
		expect(toHex(encode('中文', 'gbk'))).toBe('d6 d0 ce c4');
		expect(toHex(encode('日本ｱ', 'shift_jis'))).toBe('93 fa 96 7b b1');
		expect(toHex(encode('한', 'euc-kr'))).toBe('c7 d1');
		expect(toHex(encode('é', 'latin1'))).toBe('e9');
		expect(toHex(encode('A😀', 'utf-16be'))).toBe('00 41 d8 3d de 00');
	});
	it('names what it cannot encode', () => {
		expect(() => encode('a中', 'ascii')).toThrow('中');
		expect(() => encode('😀', 'big5')).toThrow('😀');
	});
	it('reads hex as people write it', () => {
		for (const text of ['48 65 0a', '48650a', '0x48, 0x65, 0xA', '\\x48\\x65\\x0a'])
			expect(parseHex(text)).toEqual([0x48, 0x65, 0x0a]);
		expect(() => parseHex('4g')).toThrow('g');
		expect(() => parseHex('486')).toThrow('half a byte');
	});
	it('draws control characters', () => expect(visible('a\r\n')).toBe('a␍␊'));
});

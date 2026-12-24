import { describe, expect, it } from 'vitest';
import { decodeRaw, encodeRaw, formatOf, TextFormatError, toRaw, toText } from './textFormat';

const bytes = (...parts: Array<string | number[]>) =>
  Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [...new TextEncoder().encode(p)] : p)));
/** jsdom and Node have a Uint8Array each, which toEqual tells apart. */
const plain = (data: Uint8Array) => [...data];
const BOM = [0xef, 0xbb, 0xbf];

/** Open the bytes, edit the text, save: what the editor does to a file. */
const edit = (file: Uint8Array, change: (text: string) => string) => {
  const raw = decodeRaw(file);
  return encodeRaw(toRaw(change(toText(raw)), formatOf(raw), raw));
};
const files: Array<[string, Uint8Array]> = [
  ['empty', bytes()],
  ['only a mark', bytes(BOM)],
  ['LF', bytes('a\nb\n')],
  ['LF without a final newline', bytes('a\nb')],
  ['CRLF', bytes('a\r\nb\r\n')],
  ['CRLF without a final newline', bytes('a\r\nb')],
  ['CR', bytes('a\rb\r')],
  ['a mark and CRLF', bytes(BOM, 'a\r\nb\r\n')],
  ['a mark inside the text', bytes(BOM, 'a\uFEFFb\n')],
  ['mixed endings', bytes('a\r\nb\nc\rd\r\n\n')],
  ['emoji and accents', bytes('👨‍👩‍👧 cafe\u0301 café\r\n')],
];

describe('bytes that go through the editor', () => {
  it.each(files)('%s: unchanged text gives the same bytes', (_name, file) => {
    expect(plain(edit(file, (t) => t))).toEqual(plain(file));
  });

  it.each(files)('%s: the text has no mark at the start and only \\n', (_name, file) => {
    const text = toText(decodeRaw(file));
    expect(text).not.toMatch(/^\uFEFF|\r/);
  });

  it.each([
    ['CRLF', bytes('a\r\nb\r\n'), bytes('aX\r\nb\r\nY\r\n')],
    ['a mark', bytes(BOM, 'a\nb\n'), bytes(BOM, 'aX\nb\nY\n')],
    ['CR', bytes('a\rb\r'), bytes('aX\rb\rY\r')],
  ])('%s survives an edit', (_name, before, after) => {
    expect(plain(edit(before, (t) => t.replace('a', 'aX') + 'Y\n'))).toEqual(plain(after));
  });

  it('refuses bytes that are not UTF-8 instead of replacing them', () => {
    expect(() => decodeRaw(bytes('caf', [0xe9], '\n'))).toThrow(TextFormatError);
    expect(() => decodeRaw(bytes([0xff, 0xfe, 0x61, 0x00]))).toThrow(/not UTF-8/);
  });

  it('refuses half a character instead of replacing it', () => {
    expect(() => encodeRaw('a\ud83d')).toThrow(TextFormatError);
    expect(plain(encodeRaw('😀'))).toEqual(plain(bytes('😀')));
  });
});

describe('formatOf', () => {
  it.each([
    ['', '\n'],
    ['a', '\n'],
    ['a\n', '\n'],
    ['a\r\n', '\r\n'],
    ['a\r', '\r'],
    ['a\r\nb\n', 'mixed'],
    ['a\r\nb\r', 'mixed'],
  ])('%j', (raw, newline) => {
    expect(formatOf(raw)).toEqual({ bom: false, newline });
    expect(formatOf(`\uFEFF${raw}`)).toEqual({ bom: true, newline });
  });
});

describe('a file with mixed endings', () => {
  const raw = 'one\r\ntwo\nthree\r\n\nfive\n';
  const save = (text: string, previous = raw) => toRaw(text, formatOf(previous), previous);
  const change = (from: string | RegExp, to: string) => save(toText(raw).replace(from, to));

  it.each([
    ['typing in a line', 'two', 'two!', 'one\r\ntwo!\nthree\r\n\nfive\n'],
    ['splitting a CRLF line', 'three', 'th\nree', 'one\r\ntwo\nth\nree\r\n\nfive\n'],
    ['splitting an LF line', 'two', 't\nwo', 'one\r\nt\r\nwo\nthree\r\n\nfive\n'],
    ['joining two lines', 'two\nthree', 'twothree', 'one\r\ntwothree\r\n\nfive\n'],
    ['removing a line', 'two\n', '', 'one\r\nthree\r\n\nfive\n'],
    ['adding a line', 'three\n', 'three\nnew\n', 'one\r\ntwo\nthree\r\nnew\r\n\nfive\n'],
    ['adding a line at the end', /$/, 'six\n', 'one\r\ntwo\nthree\r\n\nfive\nsix\n'],
    ['adding a line at the start', /^/, 'zero\n', 'zero\r\none\r\ntwo\nthree\r\n\nfive\n'],
    ['removing the final newline', /\n$/, '', 'one\r\ntwo\nthree\r\n\nfive'],
    ['replacing in many lines at once', /e/g, 'E', 'onE\r\ntwo\nthrEE\r\n\nfivE\n'],
  ])('%s leaves the other lines’ endings alone', (_name, from, to, expected) => {
    expect(change(from, to)).toBe(expected);
  });

  it('keeps an untouched line’s ending between two places where lines were added', () => {
    expect(save('X\none\ntwo\nthree\n\nfive\nY\n')).toBe('X\r\none\r\ntwo\nthree\r\n\nfive\nY\n');
    expect(save('one!\n+\ntwo\nthree\n\n+\nfive!\n')).toMatch(/two\nthree\r\n\n/);
  });

  it('refuses when equal lines had different endings and it cannot tell them apart', () => {
    const twins = 'a\r\n\r\nb\n\nc\n';
    expect(() => save('A\n+\n\nb\n\nC\n', twins)).toThrow(/mixes line endings/);
    // The same lines, changed in one place, are no problem.
    expect(save('a\n+\n\nb\n\nc\n', twins)).toBe('a\r\n+\r\n\r\nb\n\nc\n');
  });

  it('an emptied line between CR and LF stays a line', () => {
    expect(save('a\n\nc\n', 'a\rb\nc\r\n')).toBe('a\r\rc\r\n');
  });

  it('replacing everything is allowed', () => {
    expect(save('new\ntext\n')).toBe('new\r\ntext\n');
    expect(save('')).toBe('');
  });

  it('random edits never change the ending of a line outside the edit', () => {
    let seed = 11;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 500; round++) {
      const lines = Array.from({ length: 8 }, (_, i) => `line${i}`);
      const ends = lines.map(() => ['\n', '\r\n', '\r'][random(3)]);
      const file = lines.map((l, i) => l + ends[i]).join('');
      const text = toText(file);
      const from = random(text.length);
      const to = from + random(text.length - from);
      const next = text.slice(0, from) + ['', 'x', '\n', 'p\nq\n'][random(4)] + text.slice(to);
      const saved = toRaw(next, formatOf(file), file);
      expect(toText(saved)).toBe(next);
      lines.forEach((line, i) => {
        const start = i * 6;
        const outside = start + 6 <= from || start > to;
        if (outside) expect(saved, JSON.stringify({ file, next })).toContain(line + ends[i]);
      });
    }
  });
});

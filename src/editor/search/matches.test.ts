import { afterEach, describe, expect, it, vi } from 'vitest';
import { MatchList, MatchScanner, type SearchOptions } from './matches';
import { localeFile, markdownPost } from './matches.fixtures';

const scan = (text: string, query: string, options: Partial<SearchOptions> = {}) =>
  new MatchScanner<string>().scan({ text, query, token: 'doc', ...options });

/** The ranges of a scan that must complete. */
async function ranges(text: string, query: string, options?: Partial<SearchOptions>) {
  const result = await scan(text, query, options);
  if (result.status !== 'complete') throw new Error(`scan was ${result.status}`);
  return [...result.matches].map(({ from, to }) => [from, to]);
}

const COMPOSED = 'caf\u00e9';
const DECOMPOSED = 'cafe\u0301';
const FAMILY = '👨‍👩‍👧‍👦';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('whole graphemes', () => {
  it('a plain e is in neither form of é', async () => {
    expect(await ranges(COMPOSED, 'e')).toEqual([]);
    expect(await ranges(DECOMPOSED, 'e')).toEqual([]);
    expect(await ranges(`${DECOMPOSED} e`, 'e')).toEqual([[6, 7]]);
  });

  it('the two forms of é match each other, with the offsets of the text as it is', async () => {
    const text = `${DECOMPOSED} ${COMPOSED}`;
    for (const query of [COMPOSED, DECOMPOSED, 'CAF\u00c9', 'CAFE\u0301']) {
      expect(await ranges(text, query)).toEqual([
        [0, 5],
        [6, 10],
      ]);
    }
  });

  it('a person is not found inside a family, the family is', async () => {
    expect(await ranges(FAMILY, '👨')).toEqual([]);
    expect(await ranges(`${FAMILY}👨`, '👨')).toEqual([[11, 13]]);
    expect(await ranges(`a${FAMILY}b`, FAMILY)).toEqual([[1, 12]]);
  });

  it('a skin tone and a flag are not split', async () => {
    expect(await ranges('👍🏽', '👍')).toEqual([]);
    // F R + E S also contains R E.
    expect(await ranges('🇫🇷🇪🇸', '🇷🇪')).toEqual([]);
    expect(await ranges('🇫🇷🇪🇸', '🇪🇸')).toEqual([[4, 8]]);
  });

  it('a digit that an Arabic number sign encloses is not found by itself', async () => {
    expect(await ranges('\u06001 1', '1')).toEqual([[3, 4]]);
  });

  it('CR LF is one character', async () => {
    expect(await ranges('a\r\nb', '\n')).toEqual([]);
    expect(await ranges('a\r\nb', 'a\r\nb')).toEqual([[0, 4]]);
  });

  it('agrees with a search over every grapheme, wherever ASCII meets other text', async () => {
    const pieces = ['a', 'b', '\u0301', 'é', 'H\u0331', '\u1e96', '\r', '\n', '👨', '\u200d', '👩', '\u0600', '1', '語'];
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const make = (n: number) => Array.from({ length: n }, () => pieces[random(pieces.length)]).join('');
    const split = (s: string) =>
      [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(s)].map((g) => ({
        from: g.index,
        key: g.segment.normalize('NFC').toLowerCase().normalize('NFC'),
      }));
    let hits = 0;
    for (let round = 0; round < 400; round++) {
      const text = make(40);
      const query = make(1 + random(3));
      const [hay, needle] = [split(text), split(query)];
      const expected: number[][] = [];
      for (let i = 0; i + needle.length <= hay.length; ) {
        if (needle.every((g, j) => g.key === hay[i + j].key)) {
          expected.push([hay[i].from, hay[i + needle.length]?.from ?? text.length]);
          i += needle.length;
        } else i += 1;
      }
      hits += expected.length;
      expect(await ranges(text, query), JSON.stringify({ text, query })).toEqual(expected);
    }
    expect(hits).toBeGreaterThan(200);
  });
});

describe('case', () => {
  it('is ignored by default and respected on request', async () => {
    expect(await ranges('Save save', 'SAVE')).toHaveLength(2);
    expect(await ranges('Save save', 'save', { matchCase: true })).toEqual([[5, 9]]);
    expect(await ranges('Élan élan', 'élan', { matchCase: true })).toEqual([[5, 9]]);
  });

  it('a letter matches its capital, also when only one of them has a code point', async () => {
    for (const [capital, small] of [
      ['H\u0331', '\u1e96'],
      ['J\u030c', '\u01f0'],
      ['T\u0308', '\u1e97'],
    ]) {
      expect(await ranges(`${small} ${capital}`, capital)).toEqual([
        [0, 1],
        [2, 4],
      ]);
      expect(await ranges(`${small} ${capital}`, small)).toHaveLength(2);
      expect(await ranges(`${small} ${capital}`, small, { matchCase: true })).toEqual([[0, 1]]);
    }
  });

  it('a dotted I, which grows in lowercase, does not shift the offsets after it', async () => {
    expect('İx'.toLowerCase()).toHaveLength(3);
    expect(await ranges('İx', 'x')).toEqual([[1, 2]]);
    expect(await ranges('İstanbul', 'İSTANBUL')).toEqual([[0, 8]]);
    // Lowercase does not depend on the language, so İ and ı are letters of their own.
    expect(await ranges('İıIi', 'i', { locale: 'tr' })).toEqual([
      [2, 3],
      [3, 4],
    ]);
  });
});

describe('literal, ordered, not overlapping', () => {
  it('finds aa once in aaa and twice in aaaa', async () => {
    expect(await ranges('aaa', 'aa')).toEqual([[0, 2]]);
    expect(await ranges('aaaa', 'aa')).toEqual([
      [0, 2],
      [2, 4],
    ]);
  });

  it('finds a match that starts inside a failed one', async () => {
    expect(await ranges('aabaabaac', 'aabaac')).toEqual([[3, 9]]);
  });

  it('gives no meaning to pattern and replacement characters', async () => {
    expect(await ranges('a.c abc $& \\n', 'a.c')).toEqual([[0, 3]]);
    expect(await ranges('a.c abc $& \\n', '$&')).toEqual([[8, 10]]);
    expect(await ranges('a.c abc $& \\n', '\\n')).toEqual([[11, 13]]);
  });

  it('an empty query, an empty text and a query longer than the text match nothing', async () => {
    expect(await ranges('abc', '')).toEqual([]);
    expect(await ranges('', 'a')).toEqual([]);
    expect(await ranges('ab', 'abc')).toEqual([]);
    // Longer in units, not in characters.
    expect(await ranges('\u00e9', 'e\u0301')).toEqual([[0, 1]]);
  });

  it('finds Arabic between English, in the order of the text', async () => {
    const text = 'Save حفظ الملف then حفظ';
    expect(await ranges(text, 'حفظ')).toEqual([
      [5, 8],
      [20, 23],
    ]);
    expect(await ranges(text, 'then')).toEqual([[15, 19]]);
  });
});

describe('whole word', () => {
  const whole = { wholeWord: true, locale: 'en' };

  it('needs a boundary at both ends', async () => {
    expect(await ranges('cat concat cats cat.', 'cat', whole)).toEqual([
      [0, 3],
      [16, 19],
    ]);
    expect(await ranges('snake_case case', 'case', whole)).toEqual([[11, 15]]);
    expect(await ranges(`${DECOMPOSED}s ${DECOMPOSED}`, COMPOSED, whole)).toEqual([[7, 12]]);
  });

  // Unicode's rules, which the specification asks for. IR-230 decides whether that is
  // what its Whole word control should do in source files.
  it('sees no boundary at a dot, colon or apostrophe between two letters', async () => {
    for (const text of ['user.save()', '"button.save": 1', 'a:save', 'l’save']) {
      expect(await ranges(text, 'save', whole), text).toEqual([]);
      expect(await ranges(text, 'save'), text).toHaveLength(1);
    }
    expect(await ranges('x-save, save(), "save"', 'save', whole)).toHaveLength(3);
  });

  it.each(['', 'en_US', 'en-US@posix'])('a locale that is not a language tag (%j) is ignored', async (locale) => {
    expect(await ranges('cat cats', 'cat', { wholeWord: true, locale })).toEqual([[0, 3]]);
  });

  it('a refused candidate does not hide a match that overlaps it', async () => {
    // "a a" at 1 starts inside "xa"; the one at 3 is a match.
    expect(await ranges('xa a a', 'a a', whole)).toEqual([[3, 6]]);
  });

  it('works where words have no spaces between them', async () => {
    const text = '日本語を勉強する';
    expect(await ranges(text, '勉強', { wholeWord: true, locale: 'ja' })).toEqual([[4, 6]]);
    expect(await ranges(text, '強', { wholeWord: true, locale: 'ja' })).toEqual([]);
    expect(await ranges(text, '強')).toEqual([[5, 6]]);
  });
});

describe('without Intl.Segmenter', () => {
  const withoutSegmenter = () => vi.stubGlobal('Intl', { ...Intl, Segmenter: undefined });

  it('plain ASCII is still searched', async () => {
    withoutSegmenter();
    expect(await ranges('Save save', 'save')).toHaveLength(2);
  });

  it.each([
    ['text', COMPOSED, 'e', {}, 'grapheme'],
    ['query', 'cafe', 'é', {}, 'grapheme'],
    ['whole word', 'cat', 'cat', { wholeWord: true }, 'word'],
  ] as const)('refuses and says what is missing: %s', async (_n, text, query, options, missing) => {
    withoutSegmenter();
    const result = await scan(text, query, options);
    expect(result).toMatchObject({ status: 'unavailable', missing });
    expect(result).not.toHaveProperty('matches');
  });
});

describe('cancelling', () => {
  // A short text and the real clock: the whole scan fits in one slice.
  it.each<[string, (scanner: MatchScanner<string>, abort: AbortController) => void]>([
    ['cancel()', (scanner) => scanner.cancel()],
    ['a newer scan', (scanner) => void scanner.scan({ text: 'b', query: 'b', token: 'new' })],
    ['an abort', (_scanner, abort) => abort.abort()],
  ])('%s right after the start of a short scan', async (_name, stop) => {
    const scanner = new MatchScanner<string>();
    const abort = new AbortController();
    const running = scanner.scan({ text: 'aaa', query: 'a', token: 'doc' }, abort.signal);
    stop(scanner, abort);
    const result = await running;
    expect(result.status).toBe('cancelled');
    expect(result).not.toHaveProperty('matches');
  });

  // A clock that jumps makes every slice end at its first look, so each scan has to give
  // way many times.
  const tinySlices = () => {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 5));
  };

  it('a newer scan cancels the older one, which reports no count', async () => {
    tinySlices();
    const scanner = new MatchScanner<string>();
    const text = 'e'.repeat(20_000);
    const old = scanner.scan({ text, query: 'e', token: 'old' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const latest = scanner.scan({ text, query: 'ee', token: 'new' });

    const [first, second] = await Promise.all([old, latest]);
    expect(first).toMatchObject({ status: 'cancelled', request: { token: 'old' } });
    expect(first).not.toHaveProperty('matches');
    expect(second).toMatchObject({ status: 'complete', matches: { length: 10_000 } });
    expect(second.request.token).toBe('new');
    expect(second.generation).toBeGreaterThan(first.generation);
  });

  it.each(['before', 'during'])('an abort %s the scan', async (when) => {
    tinySlices();
    const abort = new AbortController();
    if (when === 'before') abort.abort();
    const running = new MatchScanner<string>().scan(
      { text: 'e'.repeat(20_000), query: 'e', token: 'doc' },
      abort.signal,
    );
    await new Promise((resolve) => setTimeout(resolve, 2));
    abort.abort();
    expect((await running).status).toBe('cancelled');
  });

  it('cancel() without a new scan', async () => {
    tinySlices();
    const scanner = new MatchScanner<string>();
    const running = scanner.scan({ text: 'e'.repeat(20_000), query: 'e', token: 'doc' });
    scanner.cancel();
    expect((await running).status).toBe('cancelled');
  });
});

describe('MatchList', () => {
  const list = new MatchList(Uint32Array.of(2, 4, 4, 6, 10, 12));

  it('finds the next match from a position', () => {
    expect([0, 2, 3, 4, 7, 10, 11].map((at) => list.indexFrom(at))).toEqual([0, 0, 1, 1, 2, 2, 3]);
    expect(list.at(1)).toEqual({ from: 4, to: 6 });
  });

  it('gives only the matches on screen, one that sticks out at the top included', () => {
    expect([...list.within(3, 10)]).toEqual([
      { from: 2, to: 4 },
      { from: 4, to: 6 },
    ]);
    expect([...list.within(6, 10)]).toEqual([]);
    expect([...list.within(0, 100)]).toEqual([...list]);
  });
});

describe('the plan’s fixtures', () => {
  const bytes = (s: string) => new TextEncoder().encode(s).length;
  const post = markdownPost();
  const locale = localeFile();

  it('have the sizes the plan names', () => {
    expect(bytes(post) / 1024).toBeCloseTo(100, 0);
    expect(bytes(locale) / 1024 / 1024).toBeCloseTo(1, 2);
    expect(() => JSON.parse(locale)).not.toThrow();
  });

  it('every hit is a whole e, dense hits included', async () => {
    for (const [text, query] of [
      [post, 'Marta Kovács'],
      [locale, 'e'],
    ]) {
      const found = await ranges(text, query);
      expect(found.length).toBe(text.toLowerCase().split(query.toLowerCase()).length - 1);
    }
  });
});

// Finds literal text for Find and Replace (EDITOR_TEXT_EDITING_SPEC §4). The count, the
// highlights and the replacements must all come from this one scan: two ways of finding
// would sooner or later disagree about what "7 matches" are.
//
// It compares whole graphemes, what a reader sees as one character. A search over
// UTF-16 units finds the `e` inside `é`, or one person inside a family emoji, and
// replacing that hit breaks the character. Graphemes are compared in NFC, so the two
// encodings of `é` match each other. Ranges always point into the original text.
//
// The scan works in short slices and gives way in between, so typing stays responsive
// and an outdated scan stops early.

export interface SearchOptions {
  query: string;
  /** Default: ignore case, by Unicode lowercase, independent of the locale. */
  matchCase?: boolean;
  /** Both ends of a match must be word boundaries in `locale`. By Unicode's rules there is
   *  none at a dot, colon or apostrophe between two letters: `save` is not a whole word in
   *  `user.save()`. */
  wholeWord?: boolean;
  /** BCP 47 tag of the UI language; only word boundaries depend on it. The browser's own
   *  language is used if it is not a valid tag. */
  locale?: string;
}

export interface ScanRequest<Token> extends SearchOptions {
  /** The text to search. The scan holds on to it, so later edits do not affect it. */
  text: string;
  /** Names the document and revision `text` was taken from. Returned untouched. */
  token: Token;
}

/** Half-open, in UTF-16 offsets of the scanned text. */
export interface MatchRange {
  from: number;
  to: number;
}

interface ScanInfo<Token> {
  request: Readonly<ScanRequest<Token>>;
  /** Counts the scans of one {@link MatchScanner}. */
  generation: number;
  /** From the request to the result, waiting included. */
  elapsedMs: number;
}

/** Only a complete scan has matches. The other outcomes deliberately offer no count, so
 *  that a partial one cannot be shown or acted on. */
export type ScanResult<Token> = ScanInfo<Token> &
  (
    | { status: 'complete'; matches: MatchList }
    | { status: 'cancelled' }
    /** This browser cannot tell where characters (or words) end in this text. */
    | { status: 'unavailable'; missing: 'grapheme' | 'word' }
  );

/** The matches of a complete scan, in document order and without overlaps. Stored as
 *  plain offsets: a dense search has a match for every other character of the file. */
export class MatchList implements Iterable<MatchRange> {
  /** from, to, from, to, … */
  private readonly offsets: Uint32Array;
  readonly length: number;

  constructor(offsets: Uint32Array) {
    this.offsets = offsets;
    this.length = offsets.length / 2;
  }

  /** The match at `index`, which must be in range. */
  at(index: number): MatchRange {
    return { from: this.offsets[index * 2], to: this.offsets[index * 2 + 1] };
  }

  /** The index of the first match that starts at or after `position`; `length` if there
   *  is none. */
  indexFrom(position: number): number {
    let low = 0;
    let high = this.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.offsets[middle * 2] < position) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  /** The matches that touch `from`–`to`, for drawing only what is on screen. */
  *within(from: number, to: number): Generator<MatchRange> {
    let index = this.indexFrom(from);
    if (index > 0 && this.at(index - 1).to > from) index -= 1;
    for (; index < this.length && this.offsets[index * 2] < to; index++) yield this.at(index);
  }

  *[Symbol.iterator](): Generator<MatchRange> {
    for (let index = 0; index < this.length; index++) yield this.at(index);
  }
}

/** How long to work before giving way, well inside one frame. */
const SLICE_MS = 8;
/** Graphemes between two looks at the clock. */
const CLOCK_INTERVAL = 512;

/** Runs one scan at a time: starting a new one cancels the one before. */
export class MatchScanner<Token> {
  private generation = 0;

  /** Resolves in every case, cancellation included. */
  async scan(request: ScanRequest<Token>, signal?: AbortSignal): Promise<ScanResult<Token>> {
    const generation = ++this.generation;
    const start = performance.now();
    const info = () => ({ request, generation, elapsedMs: performance.now() - start });
    const cancelled = () => generation !== this.generation || (signal?.aborted ?? false);

    const missing = missingSegmentation(request);
    if (missing) return { ...info(), status: 'unavailable', missing };

    // Not before the caller is done: whoever starts a scan and cancels it or starts another
    // in the same breath would get a count, since one slice is enough for most files.
    await null;

    const found = new OffsetBuffer();
    const steps = scanSteps(request, found);
    while (!cancelled()) {
      const sliceEnd = performance.now() + SLICE_MS;
      let done = false;
      while (!done && performance.now() < sliceEnd) done = steps.next().done ?? false;
      if (done) return { ...info(), status: 'complete', matches: new MatchList(found.take()) };
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return { ...info(), status: 'cancelled' };
  }

  cancel(): void {
    this.generation += 1;
  }
}

/** Plain ASCII needs no segmenter: there, every character stands alone. */
function missingSegmentation(request: SearchOptions & { text: string }): 'grapheme' | 'word' | null {
  if ('Segmenter' in Intl && Intl.Segmenter) return null;
  if (request.wholeWord) return 'word';
  // eslint-disable-next-line no-control-regex -- the whole ASCII range is meant
  const beyondAscii = /[^\x00-\x7f]/;
  return beyondAscii.test(request.text) || beyondAscii.test(request.query) ? 'grapheme' : null;
}

/** What a grapheme is compared by: a UTF-16 unit if one is enough, else the string. */
type Key = number | string;

function wordSegmenter(locale: string | undefined): Intl.Segmenter {
  try {
    return new Intl.Segmenter(locale, { granularity: 'word' });
  } catch {
    // Not a language tag, like `en_US`. The browser's own language is close enough.
    return new Intl.Segmenter(undefined, { granularity: 'word' });
  }
}

/** Searches `request.text`, adding matches to `found`, and pauses at every `yield`. */
function* scanSteps(request: SearchOptions & { text: string }, found: OffsetBuffer): Generator<void> {
  const { text, query, matchCase = false, wholeWord = false, locale } = request;
  const wanted: Key[] = [];
  for (const cursor = new GraphemeCursor(query, matchCase); cursor.next(); ) {
    wanted.push(cursor.key);
    if (wanted.length > text.length) return;
    if (wanted.length % CLOCK_INTERVAL === 0) yield;
  }
  if (wanted.length === 0) return;

  // Knuth–Morris–Pratt over graphemes: every one is looked at once, also for a query
  // like "aaaa…b" in a line of a's. `resume[n]` is how many graphemes still match after
  // the first n + 1 did and the next one did not.
  const size = wanted.length;
  const resume = new Uint32Array(size);
  for (let i = 1, n = 0; i < size; i++) {
    while (n > 0 && wanted[i] !== wanted[n]) n = resume[n - 1];
    if (wanted[i] === wanted[n]) n += 1;
    resume[i] = n;
  }

  const words = wholeWord ? wordSegmenter(locale).segment(text) : null;
  const wordBoundary = (at: number) =>
    !words || at === text.length || words.containing(at)?.index === at;

  /** Where each of the last `size` graphemes started. */
  const starts = new Uint32Array(size);
  let matched = 0;
  let seen = 0;
  const cursor = new GraphemeCursor(text, matchCase);
  while (cursor.next()) {
    const { key } = cursor;
    starts[seen % size] = cursor.start;
    seen += 1;
    while (matched > 0 && key !== wanted[matched]) matched = resume[matched - 1];
    if (key === wanted[matched]) matched += 1;
    if (matched === size) {
      const from = starts[seen % size];
      if (wordBoundary(from) && wordBoundary(cursor.end)) {
        found.add(from, cursor.end);
        matched = 0;
      } else {
        matched = resume[size - 1];
      }
    }
    if (seen % CLOCK_INTERVAL === 0) yield;
  }
}

const isAscii = (unit: number) => unit < 0x80;
const CR = 13;
const LF = 10;

/** Walks the graphemes of a text without building a list of them. */
class GraphemeCursor {
  start = 0;
  end = 0;
  key: Key = -1;
  private readonly text: string;
  private readonly matchCase: boolean;
  /** The stretch being segmented and where it starts, or `null` within plain ASCII. */
  private stretch: Iterator<Intl.SegmentData> | null = null;
  private stretchStart = 0;
  /** Made on first use: a browser without it can still walk plain ASCII. */
  private made: Intl.Segmenter | null = null;

  constructor(text: string, matchCase: boolean) {
    this.text = text;
    this.matchCase = matchCase;
  }

  /** Move to the next grapheme; false at the end. */
  next(): boolean {
    this.start = this.end;
    if (this.stretch) {
      const { done, value } = this.stretch.next();
      if (!done) {
        this.end = this.stretchStart + value.index + value.segment.length;
        this.key = this.keyOf(value.segment);
        return true;
      }
      this.stretch = null;
    }
    const { text, start } = this;
    if (start === text.length) return false;

    // Between two ASCII characters there is always a boundary, CR LF excepted. Most
    // text consists of those, and the segmenter is much slower than looking.
    const unit = text.charCodeAt(start);
    if (isAscii(unit) && (start + 1 === text.length || isAscii(text.charCodeAt(start + 1)))) {
      if (unit === CR && text.charCodeAt(start + 1) === LF) {
        this.end = start + 2;
        this.key = '\r\n';
      } else {
        this.end = start + 1;
        this.key = !this.matchCase && unit >= 65 && unit <= 90 ? unit + 32 : unit;
      }
      return true;
    }

    // An ASCII character next to anything else may belong to it: a combining mark joins
    // the letter before it, an Arabic number sign the digits after it.
    let end = start + 1;
    while (end < text.length && !this.surelySplits(end)) end += 1;
    this.stretchStart = start;
    const segments = this.segmenter.segment(text.slice(start, end));
    this.stretch = segments[Symbol.iterator]();
    return this.next();
  }

  private get segmenter(): Intl.Segmenter {
    return (this.made ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' }));
  }

  private surelySplits(at: number): boolean {
    const before = this.text.charCodeAt(at - 1);
    const after = this.text.charCodeAt(at);
    return isAscii(before) && isAscii(after) && !(before === CR && after === LF);
  }

  private keyOf(grapheme: string): Key {
    const composed = grapheme.normalize('NFC');
    // Composed again: `H̱` has no code point of its own, but its lowercase `ẖ` has.
    const key = this.matchCase ? composed : composed.toLowerCase().normalize('NFC');
    return key.length === 1 ? key.charCodeAt(0) : key;
  }
}

/** Collects from/to offsets in a typed array that grows by doubling. */
class OffsetBuffer {
  private offsets = new Uint32Array(256);
  private used = 0;

  add(from: number, to: number): void {
    if (this.used === this.offsets.length) {
      const larger = new Uint32Array(this.offsets.length * 2);
      larger.set(this.offsets);
      this.offsets = larger;
    }
    this.offsets[this.used++] = from;
    this.offsets[this.used++] = to;
  }

  take(): Uint32Array {
    return this.offsets.slice(0, this.used);
  }
}

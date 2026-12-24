// What a text file is beyond its text: a byte order mark, and how its lines end. The
// editor shows and edits text with plain `\n` and no mark, so both have to be put back
// on saving. Otherwise one typed letter rewrites every line of a CRLF file
// (EDITOR_TEXT_EDITING_SPEC §6, "Ordinary writes").
//
// "Raw" is the file's exact content as a string: valid UTF-8 and raw strings correspond
// one to one. "Text" is what the editor shows.

const BOM = '\uFEFF';
const NEWLINE = /\r\n|\r|\n/g;

export type Newline = '\n' | '\r\n' | '\r';

export interface TextFormat {
  bom: boolean;
  newline: Newline | 'mixed';
}

/** An error whose message tells the user what to do about it. */
export class TextFormatError extends Error {}

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const encoder = new TextEncoder();

/** The raw string of a file. Refuses bytes that are not UTF-8: they would come back as
 *  replacement characters, and the next save would write those over the original. */
export function decodeRaw(bytes: Uint8Array): string {
  try {
    return decoder.decode(bytes);
  } catch {
    throw new TextFormatError(
      'This file is not UTF-8 text. The editor would damage it, so it was not opened.',
    );
  }
}

/** The bytes of a raw string: the one encoder, for saving and for copying a file. */
export function encodeRaw(raw: string): Uint8Array<ArrayBuffer> {
  if (/\p{Surrogate}/u.test(raw)) {
    throw new TextFormatError(
      'The text contains half of a character, which a file cannot hold. Delete it, or undo the change that left it.',
    );
  }
  return encoder.encode(raw);
}

export function toText(raw: string): string {
  const body = raw.startsWith(BOM) ? raw.slice(1) : raw;
  return body.includes('\r') ? body.replace(NEWLINE, '\n') : body;
}

export function formatOf(raw: string): TextFormat {
  const kinds = new Set(raw.includes('\r') ? raw.match(NEWLINE) : []);
  const [only = '\n'] = kinds;
  return { bom: raw.startsWith(BOM), newline: kinds.size > 1 ? 'mixed' : (only as Newline) };
}

/**
 * The raw string for `text`, which was made by editing the text of `previous`.
 *
 * A file with one kind of line ending keeps it. In a file that mixes them every line the
 * edit did not touch keeps its own, and new lines end like the line before them.
 */
export function toRaw(text: string, format: TextFormat, previous: string): string {
  const mark = format.bom ? BOM : '';
  if (format.newline === '\n') return mark + text;
  if (format.newline !== 'mixed') return mark + text.replaceAll('\n', format.newline);
  return mark + withOwnEndings(text, previous);
}

function withOwnEndings(text: string, previous: string): string {
  const before = toText(previous).split('\n');
  const after = text.split('\n');
  /** `endings[i]` follows line i of `before`; the last line has none. */
  const endings = previous.match(NEWLINE) ?? [];

  // Lines that agree from the top, and from the bottom, were not touched.
  const shorter = Math.min(before.length, after.length);
  let head = 0;
  while (head < shorter && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < shorter - head && before.at(-1 - tail) === after.at(-1 - tail)) tail += 1;
  const shift = after.length - before.length;
  const beforeEnd = before.length - tail;
  const afterEnd = after.length - tail;

  // One change can touch several places, with untouched lines between them.
  const byText = new Map<string, Set<string>>();
  for (let i = head; i < Math.min(beforeEnd, endings.length); i++) {
    const known = byText.get(before[i]);
    if (known) known.add(endings[i]);
    else byText.set(before[i], new Set([endings[i]]));
  }

  let result = '';
  let last = endings[0];
  for (let i = 0; i < after.length - 1; i++) {
    const own = byText.get(after[i]);
    // The last line of `before` had no ending; with lines added after it, it needs one.
    if (i < head || (shift === 0 && before[i] === after[i])) last = endings[i] ?? last;
    else if (i >= afterEnd) last = endings[i - shift];
    else if (own && own.size > 1) {
      throw new TextFormatError(
        'This file mixes line endings, and after this change the editor cannot tell which ones to keep. Undo it, then change fewer lines at a time.',
      );
    } else if (own) [last] = own;
    else if (shift === 0) last = endings[i];
    // The end of a line that was split, or that others were joined to.
    else if (i === afterEnd - 1 && tail > 0 && beforeEnd > head) last = endings[beforeEnd - 1];
    // Otherwise a new line, which ends like the one before it.
    // An emptied line between CR and LF would make them one CR LF, and the line vanish.
    if (last === '\n' && after[i] === '' && result.endsWith('\r')) last = '\r';
    result += after[i] + last;
  }
  return result + after[after.length - 1];
}

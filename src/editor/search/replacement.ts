// Replaces the matches of one scan (EDITOR_TEXT_EDITING_SPEC §4). First a preview says
// exactly what would change, then `applyReplacement` changes exactly that or nothing.
// Nothing is searched here: the ranges are the scan's, so what is replaced is what was
// counted and highlighted.
//
// Each replacement is one step in the undo history, never merged with typing before or
// after it. The receipt it returns can undo it only while it is still the latest change.

import { isolateHistory } from '@codemirror/commands';
import { Text, type ChangeSpec, type TransactionSpec } from '@codemirror/state';
import { sameToken, type DocumentToken } from '../../core/documentIdentity';
import type { DocumentCommands } from '../documentCommands';
import { MatchList, type MatchRange, type ScanResult, type SearchOptions } from './matches';

/** Everything the user can set. A preview is good only for the inputs it was made for. */
export interface ReplacementInputs extends SearchOptions {
  /** Inserted literally: `$1`, `\n` and `{name}` have no special meaning. */
  replacement: string;
}

export interface ReplacementPreview {
  readonly token: DocumentToken;
  readonly inputs: Readonly<ReplacementInputs>;
  readonly action: 'one' | 'all';
  /** What changes, in offsets of the scanned text. Matches that already read like the
   *  replacement are not in here. Never empty. */
  readonly ranges: MatchList;
  readonly excerpt: ReplacementExcerpt;
  /** The scanned text. */
  readonly text: string;
  /** The matches "Replace" still has to visit after this one. Empty for "all". */
  readonly remaining: MatchList;
}

/** One change with the text around it, on the same line. */
export interface ReplacementExcerpt {
  /** Whether the line goes on before `lead` and after `trail`. */
  cutBefore: boolean;
  lead: string;
  match: string;
  replacement: string;
  trail: string;
  cutAfter: boolean;
}

export interface ReplacementReceipt {
  /** The document right after the replacement. */
  readonly token: DocumentToken;
  readonly inputs: Readonly<ReplacementInputs>;
  readonly action: 'one' | 'all';
  /** How many matches were replaced. */
  readonly count: number;
  /** Where the inserted text ends; for "all", that of the last one. */
  readonly end: number;
  /** The untouched matches of the first scan, in offsets of the new text. */
  readonly remaining: MatchList;
}

type Scan = ScanResult<DocumentToken>;

/** Preview replacing the match at `index`. `null` if the scan is not complete, there is
 *  no such match, or it already reads like the replacement.
 *
 *  `previous` is the receipt of the replacement just before, if there was one. It keeps
 *  matches inside inserted text from being visited: after `a` became `aa`, neither of
 *  those is up next. A user who goes to such a match on purpose starts over from there. */
export function previewOne(
  scan: Scan,
  index: number,
  replacement: string,
  previous?: ReplacementReceipt | null,
): ReplacementPreview | null {
  if (scan.status !== 'complete' || index < 0 || index >= scan.matches.length) return null;
  const { text } = scan.request;
  const insert = asLines(replacement);
  const range = scan.matches.at(index);
  if (text.slice(range.from, range.to) === insert) return null;

  const left = previous && isRescanOf(scan, previous) ? stillMatching(scan, previous) : null;
  const all = left && indexOf(left, range) !== null ? left : scan.matches;
  return {
    token: scan.request.token,
    inputs: { ...searchOptions(scan.request), replacement },
    action: 'one',
    ranges: listOf([range]),
    excerpt: excerptOf(text, range, insert),
    text,
    remaining: listOf(all, ({ from }) => from !== range.from),
  };
}

/** Preview replacing every match, with an excerpt of the one at `current` or the next
 *  one that changes. `null` if the scan is not complete or nothing would change. */
export function previewAll(
  scan: Scan,
  replacement: string,
  current = 0,
): ReplacementPreview | null {
  if (scan.status !== 'complete') return null;
  const { text } = scan.request;
  const insert = asLines(replacement);
  const ranges = listOf(scan.matches, ({ from, to }) => text.slice(from, to) !== insert);
  if (ranges.length === 0) return null;
  const position = current < scan.matches.length ? scan.matches.at(Math.max(0, current)).from : 0;
  return {
    token: scan.request.token,
    inputs: { ...searchOptions(scan.request), replacement },
    action: 'all',
    ranges,
    excerpt: excerptOf(text, ranges.at(ranges.indexFrom(position) % ranges.length), insert),
    text,
    remaining: listOf([]),
  };
}

/** Make the change that was previewed. Changes nothing and returns `null` if `inputs`,
 *  what the user has entered by now, or the document is no longer what it was for, or if
 *  the document cannot be edited at the moment. */
export function applyReplacement(
  commands: DocumentCommands,
  preview: ReplacementPreview,
  inputs: ReplacementInputs,
): ReplacementReceipt | null {
  if (!sameInputs(preview.inputs, inputs)) return null;
  const { ranges, action, text } = preview;
  const insert = Text.of(asLines(preview.inputs.replacement).split('\n'));
  // How much longer the text is by the end of the last change.
  let grown = 0;
  const changes: ChangeSpec[] = [];
  for (const { from, to } of ranges) {
    changes.push({ from, to, insert });
    grown += insert.length - (to - from);
  }
  const end = ranges.at(ranges.length - 1).to + grown;

  const applied = commands.dispatch(preview.token, (state): TransactionSpec | null => {
    // The token says that this is the document. This says that the scan had its text.
    if (state.doc.length !== text.length || state.doc.toString() !== text) return null;
    return {
      changes,
      // "All" leaves the cursor where it is; "one" moves on, past what it inserted.
      ...(action === 'one' && { selection: { anchor: end } }),
      annotations: isolateHistory.of('full'),
      userEvent: action === 'one' ? 'input.replace' : 'input.replace.all',
    };
  });
  const after = commands.getSnapshot();
  if (!applied || !after) return null;

  const { from } = ranges.at(0);
  return {
    token: after.token,
    inputs: preview.inputs,
    action,
    count: ranges.length,
    end,
    remaining: listOf(preview.remaining, undefined, (at) => (at > from ? at + grown : at)),
  };
}

/** Undo that replacement, unless the document changed since. */
export function undoReplacement(commands: DocumentCommands, receipt: ReplacementReceipt): boolean {
  return canUndoReplacement(commands, receipt) && commands.undo(receipt.token);
}

/** Whether to still offer Undo next to the result. */
export function canUndoReplacement(
  commands: DocumentCommands,
  receipt: ReplacementReceipt,
): boolean {
  const now = commands.getSnapshot();
  return now !== null && now.access === 'edit' && sameToken(now.token, receipt.token);
}

/** After replacing one match: the index in `scan`, a new scan of the changed text, of the
 *  next match to visit, starting again from the top once. `null` if none of the original
 *  matches is left to change, or if `scan` is not a complete scan of that text. */
export function nextToReplace(scan: Scan, receipt: ReplacementReceipt): number | null {
  if (scan.status !== 'complete' || !isRescanOf(scan, receipt)) return null;
  const { text } = scan.request;
  const insert = asLines(receipt.inputs.replacement);
  const left = listOf(
    stillMatching(scan, receipt),
    ({ from, to }) => text.slice(from, to) !== insert,
  );
  if (left.length === 0) return null;
  return indexOf(scan.matches, left.at(left.indexFrom(receipt.end) % left.length));
}

function isRescanOf(scan: Scan, receipt: ReplacementReceipt): boolean {
  return (
    sameToken(scan.request.token, receipt.token) &&
    sameSearch(scan.request, receipt.inputs)
  );
}

/** The remaining matches that the new scan found too. A change can end a match next to
 *  it: `e` is no match any more once the replacement puts an accent behind it. */
function stillMatching(
  scan: Scan & { status: 'complete' },
  { remaining }: ReplacementReceipt,
): MatchList {
  return listOf(remaining, (match) => indexOf(scan.matches, match) !== null);
}

function indexOf(matches: MatchList, { from, to }: MatchRange): number | null {
  const index = matches.indexFrom(from);
  if (index === matches.length) return null;
  const match = matches.at(index);
  return match.from === from && match.to === to ? index : null;
}

function searchOptions({ query, matchCase, wholeWord, locale }: SearchOptions): SearchOptions {
  return { query, matchCase, wholeWord, locale };
}

function sameSearch(a: SearchOptions, b: SearchOptions): boolean {
  return (
    a.query === b.query &&
    (a.matchCase ?? false) === (b.matchCase ?? false) &&
    (a.wholeWord ?? false) === (b.wholeWord ?? false) &&
    a.locale === b.locale
  );
}

function sameInputs(a: ReplacementInputs, b: ReplacementInputs): boolean {
  return a.replacement === b.replacement && sameSearch(a, b);
}

/** The editor's text has only `\n`; the file's own line ends are put back on saving. */
function asLines(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

function listOf(
  ranges: Iterable<MatchRange>,
  keep: (range: MatchRange) => boolean = () => true,
  move: (offset: number) => number = (offset) => offset,
): MatchList {
  const offsets: number[] = [];
  for (const range of ranges) if (keep(range)) offsets.push(move(range.from), move(range.to));
  return new MatchList(Uint32Array.from(offsets));
}

/** About how many UTF-16 units of the line to show on each side of a change. */
const CONTEXT = 40;

function excerptOf(text: string, { from, to }: MatchRange, insert: string): ReplacementExcerpt {
  const lineStart = from === 0 ? 0 : text.lastIndexOf('\n', from - 1) + 1;
  const nextBreak = text.indexOf('\n', to);
  const lineEnd = nextBreak === -1 ? text.length : nextBreak;
  const cutBefore = from - lineStart > CONTEXT;
  const cutAfter = lineEnd - to > CONTEXT;
  const line = text.slice(lineStart, lineEnd);
  const start = cutBefore ? lineStart + characterStart(line, from - CONTEXT - lineStart) : lineStart;
  const end = cutAfter ? lineStart + characterStart(line, to + CONTEXT - lineStart) : lineEnd;
  return {
    cutBefore: start > lineStart,
    lead: text.slice(start, from),
    match: text.slice(from, to),
    replacement: insert,
    trail: text.slice(to, end),
    cutAfter,
  };
}

/** Where the character at `offset` starts, so that a cut there does not split it. */
function characterStart(line: string, offset: number): number {
  // Without a segmenter only plain ASCII can be searched, where nothing can be split.
  if (!('Segmenter' in Intl) || !Intl.Segmenter) return offset;
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  return segmenter.segment(line).containing(offset)?.index ?? offset;
}

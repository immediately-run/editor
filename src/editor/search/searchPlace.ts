// Where an open search is in the text (EDITOR_TEXT_EDITING_SPEC §4): the matches, the current
// one, and where the next step starts. It lives in the editor state, so an edit moves it
// along with the text, and it draws the matches that are on screen.
//
// The search never moves the user's selection while it is open. Hence any move of the
// selection is somebody else's, the user's or a jump to a build error, and the search
// follows it: it goes on from there, and drops what it was about to scroll to.

import {
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type Transaction,
  type TransactionSpec,
} from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import type { MatchList, MatchRange } from './matches';

export type Direction = 'next' | 'previous';

export interface SearchPlace {
  /** The matches in exactly this text, or `null` until they are known. */
  matches: MatchList | null;
  /** In offsets of this text. One of `matches`, once those are known. */
  current: MatchRange | null;
  /** Where to look from when there is no current match. */
  at: number;
  /** What to do as soon as the matches are known. */
  then: 'show' | Direction | null;
  /** The last step went past the end of the text, or its start. */
  wrapped: Direction | null;
  /** Scrolls back to where the user was, until they go elsewhere themselves. */
  back: StateEffect<unknown> | null;
}

const setPlace = StateEffect.define<SearchPlace | null>();

const placeField = StateField.define<SearchPlace | null>({
  create: () => null,
  update(place, tr) {
    for (const effect of tr.effects) if (effect.is(setPlace)) return effect.value;
    return place && follow(place, tr);
  },
});

function follow(place: SearchPlace, tr: Transaction): SearchPlace {
  // Typing is a move as well: the user is where the cursor is.
  const typed = (tr.isUserEvent('input') || tr.isUserEvent('delete')) && !tr.isUserEvent('input.replace');
  if (tr.docChanged && !typed) {
    const to = (position: number, side: 1 | -1) => tr.changes.mapPos(position, side);
    const { current } = place;
    const moved = current && { from: to(current.from, 1), to: to(current.to, -1) };
    return {
      ...place,
      matches: null,
      current: moved && moved.from < moved.to ? moved : null,
      at: moved ? moved.from : to(place.at, 1),
      wrapped: null,
      back: place.back?.map(tr.changes) ?? null,
    };
  }
  if (!tr.selection && !typed) return place;
  return {
    matches: tr.docChanged ? null : place.matches,
    current: null,
    at: tr.newSelection.main.from,
    then: null,
    wrapped: null,
    back: null,
  };
}

export const searchPlace = (state: EditorState): SearchPlace | null => state.field(placeField, false) ?? null;

const NOWHERE: SearchPlace = { matches: null, current: null, at: 0, then: null, wrapped: null, back: null };

/** Search from the selection. `back` is the scroll position to return to. */
export const startSearch = (state: EditorState, back: StateEffect<unknown> | null): TransactionSpec => ({
  effects: setPlace.of({ ...NOWHERE, at: state.selection.main.from, back, then: 'show' }),
});

/** The user is looking for something else: show the first match as soon as there is one. */
export const searchAgain = (state: EditorState): TransactionSpec => ({
  effects: setPlace.of({
    ...(searchPlace(state) ?? NOWHERE),
    matches: null,
    current: null,
    then: 'show',
    wrapped: null,
  }),
});

/** The matches of this text are known. `at` is for a document that was reloaded: its state
 *  is new and does not know where the search was. */
export function foundMatches(state: EditorState, matches: MatchList, at = 0): TransactionSpec {
  const place = searchPlace(state) ?? { ...NOWHERE, at };
  const known = { ...place, matches, then: null };
  if (place.then === 'show') return goTo(known, first(matches, place.at));
  const { current } = place;
  const index = current ? matches.indexFrom(current.from) : matches.length;
  const kept = index < matches.length && sameRange(matches.at(index), current) ? current : null;
  const settled = { ...known, current: kept };
  return place.then ? step(settled, matches, place.then) : { effects: setPlace.of(settled) };
}

/** Go to the next or the previous match, now or as soon as the matches are known. */
export function moveOn(state: EditorState, direction: Direction): TransactionSpec | null {
  const place = searchPlace(state);
  if (!place) return null;
  if (place.matches) return place.matches.length > 0 ? step(place, place.matches, direction) : null;
  return { effects: setPlace.of({ ...place, then: direction }) };
}

/** Scroll the current match into view, if there is one. */
export function showCurrent(state: EditorState): TransactionSpec | null {
  const current = searchPlace(state)?.current;
  return current ? { effects: intoView(current) } : null;
}

/** Leave the search with the current match selected, or else where the user was. */
export function endSearch(state: EditorState): TransactionSpec {
  const place = searchPlace(state);
  const done = setPlace.of(null);
  if (place?.current) {
    const { from, to } = place.current;
    return { effects: [done, intoView(place.current)], selection: { anchor: from, head: to } };
  }
  return { effects: place?.back ? [done, place.back] : done };
}

/** Which of `matches` is the current one. */
export const currentIndex = ({ matches, current }: SearchPlace): number | null =>
  matches && current ? matches.indexFrom(current.from) : null;

const sameRange = (a: MatchRange, b: MatchRange | null) => a.from === b?.from && a.to === b.to;

/** The first match from `position` on, starting over once at the top. */
const first = (matches: MatchList, position: number) =>
  matches.length === 0 ? null : matches.indexFrom(position) % matches.length;

function step(place: SearchPlace, matches: MatchList, direction: Direction): TransactionSpec {
  const { length } = matches;
  if (length === 0) return goTo(place, null);
  const here = currentIndex(place);
  const index =
    direction === 'previous'
      ? (here ?? matches.indexFrom(place.at)) - 1
      : here === null
        ? matches.indexFrom(place.at)
        : here + 1;
  const wrapped = index < 0 || index === length ? direction : null;
  const target = (index + length) % length;
  return goTo({ ...place, at: matches.at(target).from }, target, wrapped);
}

function goTo(place: SearchPlace, index: number | null, wrapped: Direction | null = null): TransactionSpec {
  const current = index === null ? null : place.matches!.at(index);
  const placed = setPlace.of({ ...place, current, wrapped });
  return { effects: current ? [placed, intoView(current)] : placed };
}

/** With a line or two around it. */
const intoView = ({ from }: MatchRange) => EditorView.scrollIntoView(from, { y: 'nearest', yMargin: 40 });

// --- drawing -----------------------------------------------------------------

const match = Decoration.mark({ class: 'cm-found' });
const currentMatch = Decoration.mark({ class: 'cm-found cm-found-current' });

const drawMatches = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet = Decoration.none;

    update(update: ViewUpdate) {
      const place = searchPlace(update.state);
      if (place === searchPlace(update.startState) && !update.viewportChanged) return;
      if (place?.matches) this.decorations = draw(update.view, place, place.matches);
      // The marks stay with an edited text until it has been searched. Those of another
      // query are wrong at once.
      else if (place && update.docChanged) this.decorations = this.decorations.map(update.changes);
      else if (!place || place.then === 'show') this.decorations = Decoration.none;
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

function draw(view: EditorView, { current }: SearchPlace, matches: MatchList): DecorationSet {
  const marks = [];
  let drawn = -1;
  for (const { from, to } of view.visibleRanges) {
    for (const range of matches.within(from, to)) {
      // Two visible ranges can touch the same match.
      if (range.from <= drawn) continue;
      drawn = range.from;
      marks.push((range.from === current?.from ? currentMatch : match).range(range.from, range.to));
    }
  }
  return Decoration.set(marks);
}

export const searchExtension: Extension = [placeField, drawMatches];

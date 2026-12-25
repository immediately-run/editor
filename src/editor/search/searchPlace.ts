// Where an open search is in the text (EDITOR_TEXT_EDITING_SPEC §4): the matches, the current
// one, and where the next step starts. It lives in the editor state, so an edit moves it
// along with the text, and it draws the matches that are on screen.
//
// Searching never moves the user's selection. Only replacing one match does, and closing the
// search puts it back. Hence any other move of the selection is somebody else's, the user's or a
// jump to a build error, and the search follows it: it goes on from there, and drops what it was
// about to scroll to.

import {
  EditorSelection,
  SelectionRange,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type Transaction,
  type TransactionSpec,
} from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { onSameLine, scrollOnSameLine, type ScrollPosition } from '../sameLine';
import type { MatchList, MatchRange } from './matches';

export type Direction = 'next' | 'previous';

export interface SearchPlace {
  /** The matches in exactly this text, or `null` until they are known. */
  matches: MatchList | null;
  /** In offsets of this text. One of `matches`, once those are known. */
  current: MatchRange | null;
  /** Where the match that was current before a reload would be now. Something else may be there:
   *  it is current again only if it turns out to be one of the matches. */
  was: MatchRange | null;
  /** Where to look from when there is no current match. */
  at: number;
  /** What to do as soon as the matches are known. */
  then: 'show' | Direction | null;
  /** The last step went past the end of the text, or its start. */
  wrapped: Direction | null;
  /** Scrolls back to where the user was, until they go elsewhere themselves. */
  back: ScrollPosition | null;
  /** Where their selection is: `'here'` in the text, until replacing a match moves that one, and
   *  `null` when a reload has lost it. */
  selection: 'here' | SelectionRange | null;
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
  const replaced = tr.isUserEvent('input.replace');
  const typed = (tr.isUserEvent('input') || tr.isUserEvent('delete')) && !replaced;
  if (tr.docChanged && !typed) {
    const to = (position: number, side: 1 | -1) => tr.changes.mapPos(position, side);
    const mapped = (selection: SearchPlace['selection']) => ({
      back: place.back?.map(tr.changes) ?? null,
      selection: selection instanceof SelectionRange ? selection.map(tr.changes) : selection,
    });
    // Replacing one match puts the selection past what it inserted, and the search goes on
    // from there. The match itself is gone, whatever the new text looks like.
    if (replaced && tr.selection) {
      const at = tr.newSelection.main.head;
      const before = place.selection === 'here' ? tr.startState.selection.main : place.selection;
      return { ...place, ...mapped(before), matches: null, current: null, at, wrapped: null };
    }
    const move = (range: MatchRange | null) => {
      const moved = range && { from: to(range.from, 1), to: to(range.to, -1) };
      return moved && moved.from < moved.to ? moved : null;
    };
    return {
      ...place,
      matches: null,
      current: move(place.current),
      was: move(place.was),
      at: to(place.current?.from ?? place.at, 1),
      wrapped: null,
      ...mapped(place.selection),
    };
  }
  if (!tr.selection && !typed) return place;
  return {
    matches: tr.docChanged ? null : place.matches,
    current: null,
    was: null,
    at: tr.newSelection.main.from,
    then: null,
    wrapped: null,
    back: null,
    selection: 'here',
  };
}

export const searchPlace = (state: EditorState): SearchPlace | null => state.field(placeField, false) ?? null;

const NOWHERE: SearchPlace = {
  matches: null,
  current: null,
  was: null,
  at: 0,
  then: null,
  wrapped: null,
  back: null,
  selection: null,
};

/** Search from the selection. `back` is the scroll position to return to. */
export const startSearch = (state: EditorState, back: ScrollPosition | null): TransactionSpec => ({
  effects: setPlace.of({ ...NOWHERE, at: state.selection.main.from, back, selection: 'here', then: 'show' }),
});

/** Go on in a document that was reloaded. Its state is new, and `last` is the one before. The
 *  text in that may be longer than this one, and its matches mean nothing here. */
export function resumeSearch({ doc }: EditorState, last: EditorState): TransactionSpec | null {
  const place = searchPlace(last);
  if (!place) return null;
  const { at, then, back, selection } = place;
  // The new state has the caret at the start. If closing no longer goes back, that one stays,
  // as after any reload: the user may have scrolled away from the old one.
  const kept = selection === 'here' ? back && last.selection.main : selection;
  const move = (position: number) => onSameLine(position, last.doc, doc);
  const match = place.current ?? place.was;
  const was = match && { from: move(match.from), to: move(match.to) };
  return {
    effects: setPlace.of({
      ...NOWHERE,
      // Nothing is left of it if its line is gone.
      was: was && was.from < was.to ? was : null,
      at: was?.from ?? move(at),
      then,
      back: back && scrollOnSameLine(back, last.doc, doc),
      selection: kept && EditorSelection.range(move(kept.anchor), move(kept.head)),
    }),
  };
}

/** The user is looking for something else: show the first match as soon as there is one. */
export function searchAgain(state: EditorState): TransactionSpec | null {
  const place = searchPlace(state);
  const again: Partial<SearchPlace> = { matches: null, current: null, was: null, then: 'show', wrapped: null };
  return place && { effects: setPlace.of({ ...place, ...again }) };
}

/** The matches of this text are known. For `room`, see `intoView`. */
export function foundMatches(state: EditorState, matches: MatchList, room: number): TransactionSpec | null {
  const place = searchPlace(state);
  if (!place) return null;
  const known = { ...place, matches, was: null, then: null };
  if (place.then === 'show') return goTo(known, first(matches, place.at), room);
  const current = place.current ?? place.was;
  const index = current ? matches.indexFrom(current.from) : matches.length;
  const kept = index < matches.length && sameRange(matches.at(index), current) ? current : null;
  const settled = { ...known, current: kept };
  return place.then ? step(settled, matches, place.then, room) : { effects: setPlace.of(settled) };
}

/** Go to the next or the previous match, now or as soon as the matches are known. */
export function moveOn(state: EditorState, direction: Direction, room: number): TransactionSpec | null {
  const place = searchPlace(state);
  if (!place) return null;
  if (place.matches) return place.matches.length > 0 ? step(place, place.matches, direction, room) : null;
  return { effects: setPlace.of({ ...place, then: direction }) };
}

/** Make the match at `index` the current one, or none of them. The next step starts there, or
 *  without a match at `from`, which is where the search came from. */
export function showMatch(
  state: EditorState,
  index: number | null,
  room: number,
  from?: number,
): TransactionSpec | null {
  const place = searchPlace(state);
  if (!place?.matches) return null;
  const at = index === null ? (from ?? place.at) : place.matches.at(index).from;
  return goTo({ ...place, at }, index, room, from !== undefined && at < from ? 'next' : null);
}

/** Leave the search with the current match selected, or else where the user was. */
export function endSearch(state: EditorState, room: number): TransactionSpec {
  const place = searchPlace(state);
  const done = setPlace.of(null);
  if (place?.current) {
    const { from, to } = place.current;
    return { effects: [done, ...intoView(place.current, room)], selection: { anchor: from, head: to } };
  }
  // The text was reloaded a moment ago. The user is still at a match, as far as anybody knows.
  if (place?.was) return { effects: done };
  const { back = null, selection = null } = place ?? {};
  if (!(selection instanceof SelectionRange)) return { effects: back ? [done, back] : done };
  // Without `back`, the text may be far from there by now.
  const { head } = selection;
  const effects = back ? [done, back] : [done, ...intoView({ from: head, to: head }, room)];
  return { effects, selection };
}

/** Leave the search without moving anything. */
export const dropSearch = (state: EditorState): TransactionSpec | null =>
  searchPlace(state) && { effects: setPlace.of(null) };

/** Which of `matches` is the current one. */
export const currentIndex = ({ matches, current }: SearchPlace): number | null =>
  matches && current ? matches.indexFrom(current.from) : null;

const sameRange = (a: MatchRange, b: MatchRange | null) => a.from === b?.from && a.to === b.to;

/** The first match from `position` on, starting over once at the top. */
const first = (matches: MatchList, position: number) =>
  matches.length === 0 ? null : matches.indexFrom(position) % matches.length;

function step(place: SearchPlace, matches: MatchList, direction: Direction, room: number): TransactionSpec {
  const { length } = matches;
  if (length === 0) return goTo(place, null, room);
  const here = currentIndex(place);
  const index =
    direction === 'previous'
      ? (here ?? matches.indexFrom(place.at)) - 1
      : here === null
        ? matches.indexFrom(place.at)
        : here + 1;
  const wrapped = index < 0 || index === length ? direction : null;
  const target = (index + length) % length;
  return goTo({ ...place, at: matches.at(target).from }, target, room, wrapped);
}

function goTo(
  place: SearchPlace,
  index: number | null,
  room: number,
  wrapped: Direction | null = null,
): TransactionSpec {
  const current = index === null ? null : place.matches!.at(index);
  const placed = setPlace.of({ ...place, current, wrapped });
  return { effects: current ? [placed, ...intoView(current, room)] : placed };
}

/** With a line or two around it. `room` is what `roomAroundLine` says: a larger margin would
 *  push the match itself out of a low pane. */
const intoView = ({ from }: MatchRange, room: number): StateEffect<unknown>[] => [
  EditorView.scrollIntoView(from, { y: 'nearest', yMargin: Math.min(room, 40) }),
  shown.of(null),
];

/** Comes with every scroll to the current match. */
const shown = StateEffect.define<null>();

/** The pixels above and below a line in the middle of the pane. */
export const roomAroundLine = (view: EditorView): number =>
  Math.max(0, (view.scrollDOM.clientHeight - view.defaultLineHeight) / 2);

// --- keeping it on screen ----------------------------------------------------

/** How long the text may still move by itself after the pane has got another size. CodeMirror
 *  only guesses the height of a line outside the screen, until it draws it. */
const SETTLE_MS = 100;

/** Keeps the current match on screen when the pane gets another size: a phone's keyboard opens
 *  and closes, and the phone turns. Not if the user has scrolled away from the match. */
const keepOnScreen = ViewPlugin.fromClass(
  class {
    /** Whether the match was on screen before the pane got its present size. */
    private onScreen = false;
    /** Runs while the pane settles. Scrolling is not the user's then. */
    private settling: ReturnType<typeof setTimeout> | undefined;
    private readonly view: EditorView;

    constructor(view: EditorView) {
      this.view = view;
      window.addEventListener('resize', this.resized);
    }

    update({ transactions, state, startState }: ViewUpdate) {
      if (transactions.some((tr) => tr.effects.some((effect) => effect.is(shown)))) this.onScreen = true;
      // An edit moved it, or it was found again after a reload. Nothing scrolled to it.
      else if (searchPlace(state)?.current !== searchPlace(startState)?.current) this.lookLater();
    }

    look() {
      const current = this.current();
      if (!current || this.settling !== undefined) return;
      const match = this.view.coordsAtPos(current.from);
      const pane = this.view.scrollDOM.getBoundingClientRect();
      this.onScreen = match !== null && match.bottom > pane.top && match.top < pane.bottom;
    }

    private current() {
      return searchPlace(this.view.state)?.current ?? null;
    }

    /** When the text has its new layout, unless there is another current match by then. */
    private lookLater() {
      const current = this.current();
      const read = () => {
        if (this.current() === current) this.look();
      };
      if (current) this.view.requestMeasure({ key: this, read });
    }

    private show() {
      const current = this.current();
      if (current) this.view.dispatch({ effects: intoView(current, roomAroundLine(this.view)) });
    }

    private readonly resized = () => {
      if (!this.onScreen) {
        this.lookLater();
        return;
      }
      clearTimeout(this.settling);
      this.settling = setTimeout(() => {
        this.settling = undefined;
        this.show();
      }, SETTLE_MS);
      this.show();
    };

    destroy() {
      clearTimeout(this.settling);
      window.removeEventListener('resize', this.resized);
    }
  },
  {
    eventObservers: {
      scroll() {
        this.look();
      },
    },
  },
);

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

export const searchExtension: Extension = [placeField, drawMatches, keepOnScreen];

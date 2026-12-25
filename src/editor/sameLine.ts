// A reload gives the view a new text, and nothing says which characters of the old one are
// still there. So a place in the old text is carried over by the number of its line.

import { ChangeSet, type Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

/** Scrolls back to where the view was when it was asked. */
export type ScrollPosition = ReturnType<EditorView['scrollSnapshot']>;

/** Where `position` of the `old` text is in the `next` one: on the line with the same number and
 *  as far in, or at the end of a line or a text that is shorter. */
export function onSameLine(position: number, old: Text, next: Text): number {
  const { number, from } = old.lineAt(position);
  if (number > next.lines) return next.length;
  const line = next.line(number);
  return Math.min(line.from + position - from, line.to);
}

/** The same for a scroll position. It has an offset in it, which only a change can move. */
export function scrollOnSameLine(scroll: ScrollPosition, old: Text, next: Text): ScrollPosition | null {
  const { from } = scroll.value.range;
  const insert = next.slice(0, onSameLine(from, old, next));
  return scroll.map(ChangeSet.of({ from: 0, to: from, insert }, old.length)) ?? null;
}

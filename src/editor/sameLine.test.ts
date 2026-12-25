import { EditorState, Text } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { onSameLine, scrollOnSameLine } from './sameLine';

const text = (...lines: string[]) => Text.of(lines);
const old = text('one', 'two', 'three');

describe('a place in a text that was replaced', () => {
  it.each([
    ['the start', 0, old, 0],
    ['the end', 13, old, 13],
    ['a longer line before it', 5, text('one, and more', 'two'), 15],
    ['a shorter line there', 7, text('one', 't', 'three'), 5],
    ['an empty line there', 7, text('one', '', 'three'), 4],
    ['fewer lines', 9, text('one', 'two'), 7],
    ['no text', 9, Text.empty, 0],
  ])('stays on its line and as far in: %s', (_, position, next, expected) => {
    expect(onSameLine(position, old, next)).toBe(expected);
    // How far the line itself is scrolled stays as it is.
    const scroll = EditorView.scrollIntoView(position, { yMargin: 7 }) as ReturnType<EditorView['scrollSnapshot']>;
    const { range, yMargin } = scrollOnSameLine(scroll, old, next)!.value;
    expect([range.head, yMargin]).toEqual([expected, 7]);
  });

  it('can be moved by the next edit, also in an empty text', () => {
    const scroll = EditorView.scrollIntoView(9) as ReturnType<EditorView['scrollSnapshot']>;
    const { changes } = EditorState.create().update({ changes: { from: 0, insert: 'ab' } });
    expect(scrollOnSameLine(scroll, old, Text.empty)!.map(changes)!.value.range.head).toBeLessThanOrEqual(2);
  });
});

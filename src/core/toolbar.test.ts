import { describe, expect, it } from 'vitest';
import { historyRefusal, menuTop, shortcut } from './toolbar';

describe('historyRefusal', () => {
  const edit = { access: 'edit', undoDepth: 1, redoDepth: 0 } as const;

  it('follows the depth of its own direction', () => {
    expect(historyRefusal('undo', edit)).toBeNull();
    expect(historyRefusal('redo', edit)).toBe('Nothing to redo');
    expect(historyRefusal('undo', { ...edit, undoDepth: 0, redoDepth: 1 })).toBe('Nothing to undo');
    expect(historyRefusal('redo', { ...edit, undoDepth: 0, redoDepth: 1 })).toBeNull();
  });

  it.each([
    ['read-only', /read-only/],
    ['conflict', /choose a version/],
    ['unavailable', /loading/],
  ] as const)('says why not while the document is %s, whatever the depth', (access, why) => {
    expect(historyRefusal('undo', { ...edit, access })).toMatch(why);
    expect(historyRefusal('redo', { ...edit, access, redoDepth: 1 })).toMatch(why);
  });
});

it('shortcut writes a key as the keyboard shows it', () => {
  expect(shortcut('Z', false)).toBe('Ctrl+Z');
  expect(shortcut('Z', true)).toBe('⌘Z');
  expect(shortcut('Shift+Z', true)).toBe('⇧⌘Z');
  expect(shortcut('Alt+F', true)).toBe('⌥⌘F');
});

it('menuTop goes below its button, higher when that does not fit, and never off the top', () => {
  expect(menuTop(48, 100, 400)).toBe(52);
  expect(menuTop(380, 100, 400)).toBe(296);
  expect(menuTop(48, 500, 400)).toBe(4);
});

// The keys of Find and Replace on a Mac (EDITOR_TEXT_EDITING_SPEC §4). CodeMirror looks at the
// platform once, when it loads.
import { act } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.hoisted(() => Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true }));
vi.mock('@immediately-run/sdk/sandboxUtils', async () => (await import('../../test/fakeHost')).sandboxUtils);
vi.mock('@immediately-run/sdk/ready', async () => (await import('../../test/fakeHost')).ready);
vi.mock('@immediately-run/sdk', async () => (await import('../../test/fakeHost')).sdk);
vi.mock('../../fs/mountFs', async () => (await import('../../test/fakeHost')).mountFs);

import { resetHost } from '../../test/fakeHost';
import { bar, field, key, open, wait } from '../../test/findApp';

beforeEach(() => {
  vi.useFakeTimers();
  resetHost({ '/a.md': 'a a' });
});
afterEach(() => vi.useRealTimers());

/** With Option held, the key types another letter. */
const replaceKey = (target: Element) => key(target, 'ƒ', { keyCode: 70, metaKey: true, altKey: true });

it('Option+Command+F opens Replace in the text and in the bar, and Ctrl+H is left alone', async () => {
  const { view } = await open();
  key(view.contentDOM, 'h', { ctrlKey: true });
  await wait();
  expect(bar()).toBeNull();
  act(() => view.dispatch({ selection: { anchor: 0, head: 1 } }));
  expect(replaceKey(view.contentDOM)).toBe(false);
  await wait();
  expect(field()).toHaveFocus();
  expect(field()).toHaveValue('a');
  expect(key(field(), 'h', { ctrlKey: true })).toBe(true);
  expect(field()).toHaveFocus();
  expect(replaceKey(field())).toBe(false);
  expect(field('With')).toHaveFocus();
});

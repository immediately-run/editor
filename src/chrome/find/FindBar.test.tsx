// IR-230 — Find in the whole app: its bar, its keys, and what happens around it. What only a
// browser does (Undo within the field, layout, scrolling, real input methods) was checked
// in Chromium; see the pull request.
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
  activeFile: '/a.md' as string | null,
  mode: 'rw' as 'ro' | 'rw',
  mounts: [] as unknown[],
  files: new Map<string, string>(),
  /** Every call that leaves the app. */
  calls: [] as string[],
  fsListeners: new Set<(c: { paths: string[]; epoch: number }) => void>(),
  messages: new Map<string, (m: unknown) => void>(),
}));
vi.mock('@immediately-run/sdk/sandboxUtils', () => ({
  addListener: (type: string, handler: (m: unknown) => void) => {
    host.messages.set(type, handler);
    return () => {};
  },
}));
vi.mock('@immediately-run/sdk/ready', () => ({ reportReady: () => {} }));
vi.mock('@immediately-run/sdk', () => ({
  useEditorContext: () => ({ activeFile: host.activeFile, openFiles: [], dirtyPaths: [] }),
  useHostTheme: () => 'dark',
  useFormFactor: () => ({ class: 'desktop', orientation: 'landscape', width: 1280, height: 800 }),
  useDiagnostics: () => ({ buildErrors: [], consoleEntries: [], provenance: null }),
  useMounts: () => host.mounts,
  getMounts: () => host.mounts,
  getAppMountPath: () => '/app',
  onFsChange: (l: (c: { paths: string[]; epoch: number }) => void) => {
    host.fsListeners.add(l);
    return () => host.fsListeners.delete(l);
  },
}));
vi.mock('../../fs/mountFs', () => ({
  fsAvailable: () => true,
  readFileText: async (p: string) => {
    host.calls.push(`read ${p}`);
    return host.files.get(p)!;
  },
  readFileBytes: async () => new Uint8Array([1]),
  writeFileText: async (p: string, text: string) => {
    host.calls.push(`write ${p}`);
    host.files.set(p, text);
  },
  exists: async (p: string) => host.files.has(p),
}));

import App from '../../App';

const wait = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

async function open() {
  const r = render(<App />);
  await wait();
  const view = EditorView.findFromDOM(r.container)!;
  return { ...r, view, rerender: () => r.rerender(<App />) };
}
type Editor = Awaited<ReturnType<typeof open>>;

const field = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Find' });
const bar = () => screen.queryByRole('search', { name: 'Find in file' });
const button = (name: string) => screen.getByRole('button', { name });
const press = (name: string) => fireEvent.click(button(name));
const count = () => document.querySelector('.ed-find-count')?.textContent;
const said = () => screen.getByRole('status').textContent?.trim();
const type = async (value: string) => {
  fireEvent.change(field(), { target: { value } });
  await wait();
};
const key = (target: Element, name: string, more: object = {}) =>
  fireEvent.keyDown(target, { key: name, keyCode: { Enter: 13, Escape: 27, Tab: 9, f: 70 }[name], ...more });
/** Whether the browser still gets the key. */
const ctrlF = (target: Element) => key(target, 'f', { ctrlKey: true });
const selected = ({ view }: Editor) => {
  const { from, to } = view.state.selection.main;
  return view.state.sliceDoc(from, to);
};

beforeEach(() => {
  vi.useFakeTimers();
  host.activeFile = '/a.md';
  host.mounts = [{ id: 'one', type: 'worktree', path: '/wt', mode: 'rw' }];
  host.files = new Map([
    ['/wt/a.md', 'one two one two one'],
    ['/wt/b.md', 'one'],
  ]);
  host.calls = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('opening Find', () => {
  it.each<[string, (e: Editor) => void]>([
    ['the button', () => press('Find')],
    ['the key in the text', (e) => void ctrlF(e.view.contentDOM)],
    [
      'the menu',
      () => {
        press('More');
        fireEvent.click(within(screen.getByRole('dialog', { name: 'More' })).getByRole('button', { name: /Find in file/ }));
      },
    ],
  ])('with %s puts the focus in its field', async (_, start) => {
    const e = await open();
    act(() => e.view.dispatch({ selection: { anchor: 4, head: 7 } }));
    start(e);
    await wait();
    expect(field()).toHaveFocus();
    expect(field()).toHaveValue('two');
    expect([field().selectionStart, field().selectionEnd]).toEqual([0, 3]);
    expect(count()).toBe('1 of 2');
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('takes Ctrl+F only from the text and its own bar', async () => {
    const e = await open();
    expect(ctrlF(document.body)).toBe(true);
    expect(ctrlF(button('Undo'))).toBe(true);
    expect(bar()).toBeNull();
    expect(ctrlF(e.view.contentDOM)).toBe(false);
    await type('one');
    button('Done').focus();
    expect(ctrlF(button('Done'))).toBe(false);
    expect(field()).toHaveFocus();
    expect(field()).toHaveValue('one');
  });

  it('takes the same key with a keyboard for another script, as the text does', async () => {
    const e = await open();
    const cyrillic = (target: Element) => fireEvent.keyDown(target, { key: 'а', keyCode: 70, ctrlKey: true });
    expect(cyrillic(e.view.contentDOM)).toBe(false);
    button('Done').focus();
    expect(cyrillic(button('Done'))).toBe(false);
    expect(field()).toHaveFocus();
    // Where F is another key of a Latin keyboard, the letter counts.
    expect(fireEvent.keyDown(field(), { key: 'u', keyCode: 70, ctrlKey: true })).toBe(true);
  });
});

describe('the keys', () => {
  it('Enter and Shift+Enter move on without leaving the field, and say where they are', async () => {
    await open();
    press('Find');
    await type('one');
    expect(count()).toBe('1 of 3');
    expect(said()).toBe('');
    await wait(500);
    expect(said()).toBe('1 of 3');
    key(field(), 'Enter');
    expect(count()).toBe('2 of 3');
    key(field(), 'Enter', { shiftKey: true });
    key(field(), 'Enter', { shiftKey: true });
    expect(count()).toBe('3 of 3');
    await wait(500);
    expect(said()).toBe('Back at the end: 3 of 3');
    expect(field()).toHaveFocus();
  });

  it('Tab is never taken in the bar, and leaves the text after Escape', async () => {
    const e = await open();
    press('Find');
    await type('one');
    expect(key(field(), 'Tab')).toBe(true);
    expect(key(button('Next match'), 'Tab')).toBe(true);
    act(() => e.view.focus());
    expect(key(e.view.contentDOM, 'Escape')).toBe(false);
    expect(bar()).toBeNull();
    expect(selected(e)).toBe('one');
    expect(key(e.view.contentDOM, 'Tab')).toBe(true);
    expect(e.view.state.doc.toString()).toBe('one two one two one');
  });

  it('those of an input method are left alone, and its text is searched when it is done', async () => {
    await open();
    press('Find');
    fireEvent.compositionStart(field());
    await type('one');
    expect(count()).toBe('');
    key(field(), 'Enter', { isComposing: true });
    key(field(), 'Escape', { keyCode: 229 });
    expect(bar()).not.toBeNull();
    fireEvent.compositionEnd(field());
    await wait();
    expect(count()).toBe('1 of 3');
  });

  it('no result is shown or read out beside a word it is not about', async () => {
    await open();
    press('Find');
    await type('zzz');
    expect(count()).toBe('No matches');
    fireEvent.compositionStart(field());
    await type('one');
    expect(count()).toBe('');
    // The word may well be there, so the buttons work.
    expect(button('Next match')).not.toHaveAttribute('aria-disabled', 'true');
    await wait(1000);
    expect(said()).toBe('');
    fireEvent.compositionEnd(field());
    await wait();
    expect(count()).toBe('1 of 3');
  });

  it('a button ends an open word, which a phone’s keyboard does not', async () => {
    await open();
    press('Find');
    fireEvent.compositionStart(field());
    await type('two');
    // jsdom does not end a composition with the focus.
    field().addEventListener('blur', () => fireEvent.compositionEnd(field()), { once: true });
    press('Next match');
    await wait();
    expect(count()).toBe('1 of 2');
    expect(field()).toHaveFocus();
  });
});

describe('closing Find', () => {
  it.each<[string, () => void]>([
    ['Escape', () => void key(field(), 'Escape')],
    ['Done with a mouse', () => (fireEvent.pointerDown(button('Done'), { pointerType: 'mouse' }), press('Done'))],
    [
      'Done with the keyboard, after a touch',
      () => {
        fireEvent.pointerDown(button('Next match'), { pointerType: 'touch' });
        key(button('Done'), 'Enter');
        press('Done');
      },
    ],
  ])('by %s puts the focus in the text, on the match', async (_, close) => {
    const e = await open();
    press('Find');
    await type('two');
    close();
    await wait();
    expect(e.view.contentDOM).toHaveFocus();
    expect(selected(e)).toBe('two');
    expect(button('Undo')).toBeInTheDocument();
  });

  it('by touch selects the match but leaves the text, and so the keyboard, alone', async () => {
    const e = await open();
    press('Find');
    await type('two');
    fireEvent.pointerDown(button('Done'), { pointerType: 'touch' });
    press('Done');
    await wait();
    expect(button('Find')).toHaveFocus();
    expect(selected(e)).toBe('two');
  });

  it('is not needed to hide a phone’s keyboard', async () => {
    await open();
    press('Find');
    await type('one');
    press('Hide keyboard');
    expect(button('Next match')).toHaveFocus();
    expect(count()).toBe('1 of 3');
  });

  it('without a match leaves the selection as it was', async () => {
    const e = await open();
    act(() => e.view.dispatch({ selection: { anchor: 5 } }));
    press('Find');
    await type('three');
    expect(count()).toBe('No matches');
    expect(button('Next match')).toHaveAttribute('aria-disabled', 'true');
    press('Next match');
    expect(said()).toBe('No matches');
    key(field(), 'Escape');
    expect(e.view.state.selection.main).toMatchObject({ from: 5, to: 5 });
  });
});

describe('Options', () => {
  const option = (name: RegExp) => within(screen.getByRole('dialog', { name: 'Options' })).getByRole('button', { name });
  it('switches case and whole words, and keeps Undo within reach', async () => {
    const e = await open();
    act(() => e.view.dispatch({ changes: { from: 0, insert: 'One ones ' }, userEvent: 'input.type' }));
    press('Find');
    await type('one');
    expect(count()).toBe('1 of 5');
    press('Options');
    expect(option(/Whole word/)).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(option(/Whole word/));
    await wait();
    expect(count()).toBe('1 of 4');
    press('Options');
    expect(option(/Whole word/)).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(option(/Match case/));
    await wait();
    expect(count()).toBe('1 of 3');
    press('Options');
    fireEvent.click(option(/Undo/));
    await wait();
    expect(e.view.state.doc.toString()).toBe('one two one two one');
    expect(said()).toBe('Undone');
    press('Options');
    expect(option(/Undo/)).toHaveAttribute('aria-disabled', 'true');
    expect(option(/Undo/)).toHaveAttribute('title', 'Nothing to undo');
  });

  it('gives the focus back to its button, which Safari does not focus on a click', async () => {
    await open();
    press('Find');
    expect(field()).toHaveFocus();
    // What has the focus when the menu opens gets it back when it closes.
    const { showModal } = HTMLDialogElement.prototype;
    let before: Element | null = null;
    vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (this: HTMLDialogElement) {
      before = document.activeElement;
      showModal.call(this);
    });
    press('Options');
    expect(before).toBe(button('Options'));
  });

  it('acts only on the text it was opened for', async () => {
    const e = await open();
    press('Find');
    await type('one');
    press('Options');
    host.files.set('/wt/a.md', 'zero one');
    act(() => host.fsListeners.forEach((l) => l({ paths: ['/a.md'], epoch: 1 })));
    await wait(1000);
    act(() => e.view.dispatch({ changes: { from: 0, insert: 'x' }, userEvent: 'input.type' }));
    fireEvent.click(option(/Undo/));
    expect(said()).toBe('Can’t undo right now');
    expect(e.view.state.doc.toString()).toBe('xzero one');
  });
});

describe('around the search', () => {
  it('turning the phone keeps the query and the match', async () => {
    const e = await open();
    press('Find');
    await type('one');
    key(field(), 'Enter');
    const scrolled = vi.spyOn(e.view, 'dispatch');
    act(() => void window.dispatchEvent(new Event('resize')));
    expect(scrolled).toHaveBeenCalledOnce();
    await wait();
    expect(field()).toHaveValue('one');
    expect(count()).toBe('2 of 3');
  });

  it('another file closes it, also when the first one comes back', async () => {
    const e = await open();
    press('Find');
    await type('one');
    host.activeFile = '/b.md';
    e.rerender();
    expect(bar()).toBeNull();
    await wait();
    host.activeFile = '/a.md';
    e.rerender();
    await wait();
    expect(bar()).toBeNull();
    expect(document.querySelector('.cm-found')).toBeNull();
    press('Find');
    expect(field()).toHaveValue('');
  });

  it('leaves no marks when the working tree goes away and comes back', async () => {
    const e = await open();
    press('Find');
    await type('one');
    const { mounts } = host;
    host.mounts = [];
    e.rerender();
    await wait();
    host.mounts = mounts;
    e.rerender();
    await wait();
    expect(bar()).toBeNull();
    expect(EditorView.findFromDOM(e.container)?.state.doc.toString()).toBe('one two one two one');
    expect(document.querySelector('.cm-found')).toBeNull();
  });

  it('a change from outside is searched again without moving the user', async () => {
    const e = await open();
    press('Find');
    await type('one');
    host.files.set('/wt/a.md', 'zero one one');
    act(() => host.fsListeners.forEach((l) => l({ paths: ['/a.md'], epoch: 1 })));
    await wait(1000);
    expect(e.view.state.doc.toString()).toBe('zero one one');
    expect(count()).toBe('2 matches');
    expect(field()).toHaveValue('one');
    expect(e.view.state.selection.main.head).toBe(0);
  });

  it('an edit that leaves the count as it was is not read out', async () => {
    const e = await open();
    press('Find');
    await type('one');
    act(() => e.view.dispatch({ selection: { anchor: 4 } }));
    await wait(1000);
    const region = screen.getByRole('status');
    expect(said()).toBe('3 matches');
    const before = region.textContent;
    act(() => e.view.dispatch({ changes: { from: 4, insert: 'x' }, userEvent: 'input.type' }));
    await wait(1000);
    expect(count()).toBe('3 matches');
    expect(region.textContent).toBe(before);
  });

  it('works in a read-only file', async () => {
    host.mounts = [{ id: 'one', type: 'worktree', path: '/wt', mode: 'ro' }];
    const e = await open();
    ctrlF(e.view.contentDOM);
    await type('one');
    expect(count()).toBe('1 of 3');
  });

  it('tells nobody: no file, no host call, no log and no address holds the query', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) => vi.spyOn(console, name));
    const beacon = vi.spyOn(globalThis, 'fetch');
    const e = await open();
    const before = [...host.calls];
    press('Find');
    await type('one');
    key(field(), 'Enter');
    key(field(), 'Escape');
    expect(selected(e)).toBe('one');
    await wait(5000);
    expect(host.calls).toEqual(before);
    for (const log of [...logs, beacon]) expect(log).not.toHaveBeenCalled();
    expect(location.href).not.toContain('one');
  });
});

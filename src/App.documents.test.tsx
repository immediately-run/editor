// IR-225 — the whole app, with the host pointing it at files and trees: what the user,
// or something that kept a reference, can do to a document that is no longer current.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { redoDepth, undoDepth } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface Mount {
  id: string;
  type: string;
  path: string;
  mode: 'ro' | 'rw';
}

const host = vi.hoisted(() => ({
  editorContext: { activeFile: null as string | null, openFiles: [], dirtyPaths: [] },
  mounts: [] as Mount[],
  theme: 'dark',
  files: new Map<string, string>(),
  /** Absolute paths whose reads wait for `release`. */
  held: new Map<string, () => void>(),
  writes: [] as Array<{ path: string; text: string }>,
  fsListeners: new Set<(c: { paths: string[]; epoch: number }) => void>(),
}));

vi.mock('@immediately-run/sdk/sandboxUtils', () => ({ addListener: () => () => {} }));
vi.mock('@immediately-run/sdk/ready', () => ({ reportReady: () => {} }));
vi.mock('@immediately-run/sdk', () => ({
  useEditorContext: () => host.editorContext,
  useHostTheme: () => host.theme,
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
vi.mock('./fs/mountFs', () => ({
  fsAvailable: () => true,
  readFileText: async (p: string) => {
    if (host.held.has(p)) await new Promise<void>((resolve) => host.held.set(p, resolve));
    if (!host.files.has(p)) throw new Error('ENOENT');
    return host.files.get(p)!;
  },
  readFileBytes: async () => new Uint8Array([1]),
  writeFileText: async (path: string, text: string) => {
    host.writes.push({ path, text });
    host.files.set(path, text);
  },
  exists: async (p: string) => host.files.has(p),
}));

import App from './App';

// jsdom lays nothing out; CodeMirror asks for these when it draws a focused selection.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

const own: Mount = { id: 'own', type: 'repo', path: '/mnt/own', mode: 'rw' };
const tree = (id = 'one', path = '/wt', mode: 'ro' | 'rw' = 'rw'): Mount => ({
  id,
  type: 'worktree',
  path,
  mode,
});

const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const debounce = () => act(async () => void (await vi.advanceTimersByTimeAsync(1000)));

async function openApp() {
  const r = render(<App />);
  await settle();
  const view = EditorView.findFromDOM(r.container)!;
  return {
    ...r,
    view,
    text: () => view.state.doc.toString(),
    show: async (change: () => void) => {
      change();
      r.rerender(<App />);
      await settle();
    },
  };
}
type Editor = Awaited<ReturnType<typeof openApp>>;

const externalWrite = async (path: string, text: string) => {
  host.files.set(`/wt${path}`, text);
  act(() => host.fsListeners.forEach((l) => l({ paths: [path], epoch: 1 })));
  await settle();
};

const press = (e: Editor, key: string, more: object = {}) =>
  void fireEvent.keyDown(e.view.contentDOM, {
    key,
    keyCode: key.toUpperCase().charCodeAt(0),
    ctrlKey: true,
    ...more,
  });

/** Every way in: a key the keymap handles, a paste, the history keys, and a dispatch that
 *  was kept from when the document was live. */
const attempts: Array<[string, (e: Editor) => void]> = [
  ['a typed key', (e) => void fireEvent.keyDown(e.view.contentDOM, { key: 'Enter', keyCode: 13 })],
  [
    'a paste',
    (e) => {
      const paste = new Event('paste', { bubbles: true, cancelable: true });
      Object.assign(paste, { clipboardData: { getData: () => 'PASTED', files: [] } });
      fireEvent(e.view.contentDOM, paste);
    },
  ],
  ['the undo key', (e) => press(e, 'z')],
  // CodeMirror runs this one on a read-only document as well, and its redo below.
  ['the undo-selection key', (e) => press(e, 'u')],
  [
    'a kept dispatch',
    (e) => act(() => e.view.dispatch({ changes: { from: 0, insert: 'KEPT' } })),
  ],
  [
    'a kept dispatch that turns filters off',
    (e) => act(() => e.view.dispatch({ changes: { from: 0, insert: 'KEPT' }, filter: false })),
  ],
];

/** They need something undone first. */
const redos: typeof attempts = [
  ['the redo key', (e) => press(e, 'y')],
  ['the redo-selection key', (e) => press(e, 'u', { ctrlKey: false, altKey: true })],
];

const type = (e: Editor, insert: string) =>
  act(() => e.view.dispatch({ changes: { from: e.view.state.doc.length, insert } }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  host.editorContext = { activeFile: '/a.md', openFiles: [], dirtyPaths: [] };
  host.mounts = [own, tree()];
  host.theme = 'dark';
  host.files = new Map([
    ['/wt/a.md', 'file A'],
    ['/wt/b.md', 'file B'],
    ['/mnt/own/a.md', 'the editor’s own source'],
  ]);
  host.held.clear();
  host.writes.length = 0;
  host.fsListeners.clear();
  return () => vi.useRealTimers();
});

const activate = (path: string) => () => {
  host.editorContext = { ...host.editorContext, activeFile: path };
};

/** Bring the app from a live, edited `a.md` into a state where it must not change. */
const states: Array<[string, (e: Editor) => Promise<void>]> = [
  [
    'the next file is still loading',
    async (e) => {
      host.held.set('/wt/b.md', () => {});
      await e.show(activate('/b.md'));
    },
  ],
  [
    'the user came back before either read finished',
    async (e) => {
      host.held.set('/wt/a.md', () => {});
      host.held.set('/wt/b.md', () => {});
      await e.show(activate('/b.md'));
      await e.show(activate('/a.md'));
    },
  ],
  ['an image covers the text', (e) => e.show(activate('/logo.png'))],
  ['the working tree was withdrawn', (e) => e.show(() => (host.mounts = [own]))],
  ['every mount was withdrawn', (e) => e.show(() => (host.mounts = []))],
  [
    'the working tree became read-only',
    (e) => e.show(() => (host.mounts = [own, tree('one', '/wt', 'ro')])),
  ],
  [
    'a conflict is open',
    async (e) => {
      type(e, '…');
      await externalWrite('/a.md', 'theirs');
      expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    },
  ],
];

describe('a live document', () => {
  // The controls: each way in works where it should, so its refusal below means something.
  it.each(attempts)('%s changes it', async (_name, attempt) => {
    const e = await openApp();
    type(e, '!');
    attempt(e);
    expect(e.text()).not.toBe('file A!');
  });

  it.each(redos)('%s changes it', async (_name, attempt) => {
    const e = await openApp();
    type(e, '!');
    press(e, 'z');
    expect(e.text()).toBe('file A');
    attempt(e);
    expect(e.text()).toBe('file A!');
  });
});

describe.each(states)('while %s', (_state, enter) => {
  const changesNothing = async (e: Editor, attempt: (e: Editor) => void) => {
    await debounce();
    await enter(e);
    const before = e.text();
    const depths = [undoDepth(e.view.state), redoDepth(e.view.state)];
    host.writes.length = 0;

    attempt(e);
    await debounce();
    expect(e.text()).toBe(before);
    expect([undoDepth(e.view.state), redoDepth(e.view.state)]).toEqual(depths);
    expect(host.writes).toEqual([]);
  };

  it.each(attempts)('%s changes nothing and writes nothing', async (_name, attempt) => {
    const e = await openApp();
    type(e, '!');
    await changesNothing(e, attempt);
  });

  it.each(redos)('%s changes nothing and writes nothing', async (_name, attempt) => {
    const e = await openApp();
    type(e, '!');
    press(e, 'z');
    await changesNothing(e, attempt);
  });
});

describe('switching', () => {
  it('A → B → A leaves no history and writes nothing by itself', async () => {
    const e = await openApp();
    type(e, '!');
    await debounce();
    host.writes.length = 0;
    await e.show(activate('/b.md'));
    expect(e.text()).toBe('file B');
    expect(undoDepth(e.view.state)).toBe(0);
    await e.show(activate('/a.md'));
    expect(e.text()).toBe('file A!');
    expect(undoDepth(e.view.state)).toBe(0);
    await debounce();
    expect(host.writes).toEqual([]);
  });

  it('the same path in another tree is loaded from that tree, and the last edit goes to the old one', async () => {
    const e = await openApp();
    type(e, '!');
    host.files.set('/wt2/a.md', 'file A');
    await e.show(() => (host.mounts = [own, tree('two', '/wt2')]));
    expect(e.text()).toBe('file A');
    expect(undoDepth(e.view.state)).toBe(0);
    await debounce();
    expect(host.writes).toEqual([{ path: '/wt/a.md', text: 'file A!' }]);
    expect(host.files.get('/wt2/a.md')).toBe('file A');

    type(e, '?');
    await debounce();
    expect(host.writes.at(-1)).toEqual({ path: '/wt2/a.md', text: 'file A?' });
  });

  it('a tree that is published again with the same identity keeps the document and its history', async () => {
    const e = await openApp();
    type(e, '!');
    await debounce();
    await e.show(() => (host.mounts = [own]));
    expect(e.text()).toBe('file A!');
    await e.show(() => (host.mounts = [own, tree()]));
    expect(e.text()).toBe('file A!');
    expect(undoDepth(e.view.state)).toBe(1);
    type(e, '?');
    await debounce();
    expect(host.files.get('/wt/a.md')).toBe('file A!?');
  });

  it('a change made while the tree was away is picked up when it returns', async () => {
    const e = await openApp();
    await e.show(() => (host.mounts = [own]));
    host.files.set('/wt/a.md', 'changed meanwhile');
    await e.show(() => (host.mounts = [own, tree()]));
    expect(e.text()).toBe('changed meanwhile');
  });
});

describe('changes from outside', () => {
  it('a silent reload starts a new history and is not written back', async () => {
    const e = await openApp();
    type(e, '!');
    await debounce();
    host.writes.length = 0;
    await externalWrite('/a.md', 'an agent’s version');
    expect(e.text()).toBe('an agent’s version');
    expect(undoDepth(e.view.state)).toBe(0);
    await debounce();
    expect(host.writes).toEqual([]);
  });

  const conflict = async () => {
    const e = await openApp();
    type(e, '!');
    await externalWrite('/a.md', 'theirs');
    return e;
  };

  it('the edit that was waiting to be saved is not saved over theirs', async () => {
    await conflict();
    await debounce();
    expect(host.writes).toEqual([]);
    expect(host.files.get('/wt/a.md')).toBe('theirs');
  });

  it('the edit that was waiting to be saved does not bring back a deleted file', async () => {
    const e = await openApp();
    type(e, '!');
    host.files.delete('/wt/a.md');
    act(() => host.fsListeners.forEach((l) => l({ paths: ['/a.md'], epoch: 1 })));
    await settle();
    await debounce();
    expect(screen.getByText(/this file was removed/i)).toBeInTheDocument();
    expect(host.writes).toEqual([]);
  });

  it('“Take theirs” shows their text with a new history, and undo cannot bring mine back', async () => {
    const e = await conflict();
    fireEvent.click(screen.getByRole('button', { name: /take theirs/i }));
    await settle();
    expect(e.text()).toBe('theirs');
    expect(undoDepth(e.view.state)).toBe(0);
    await debounce();
    expect(host.writes).toEqual([]);
    type(e, '!');
    await debounce();
    expect(host.files.get('/wt/a.md')).toBe('theirs!');
  });

  it.each([
    ['', () => {}],
    [', after the undo-selection key', (e: Editor) => press(e, 'u')],
  ])('“Keep mine” saves my text and keeps my history%s', async (_name, meanwhile) => {
    const e = await conflict();
    meanwhile(e);
    fireEvent.click(screen.getByRole('button', { name: /keep mine/i }));
    await debounce();
    expect(host.files.get('/wt/a.md')).toBe('file A!');
    expect(undoDepth(e.view.state)).toBe(1);
    type(e, '?');
    expect(e.text()).toBe('file A!?');
  });
});

it('a theme change keeps the undo history', async () => {
  const e = await openApp();
  type(e, '!');
  await e.show(() => (host.theme = 'light'));
  expect(undoDepth(e.view.state)).toBe(1);
});

describe('the toolbar', () => {
  const tools = () => screen.queryByRole('group', { name: 'Editing' });
  const undoButton = () => screen.getByRole('button', { name: 'Undo' });

  it('undoes the user’s edit, which is then saved', async () => {
    const e = await openApp();
    type(e, '!');
    await debounce();
    fireEvent.click(undoButton());
    expect(e.text()).toBe('file A');
    await debounce();
    expect(host.files.get('/wt/a.md')).toBe('file A');
  });

  it('is empty while the next file loads, and then belongs to that file', async () => {
    const e = await openApp();
    type(e, '!');
    host.held.set('/wt/b.md', () => {});
    await e.show(activate('/b.md'));
    expect(tools()).toBeNull();
    host.held.get('/wt/b.md')!();
    await settle();
    expect(e.text()).toBe('file B');
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('leaves the pane to an image, and to the notice about a removed file', async () => {
    const e = await openApp();
    await e.show(activate('/logo.png'));
    expect(e.container.querySelector('.ed-toolbar')).toBeNull();
    await e.show(activate('/a.md'));
    expect(tools()).toBeInTheDocument();
    host.files.delete('/wt/a.md');
    act(() => host.fsListeners.forEach((l) => l({ paths: ['/a.md'], epoch: 1 })));
    await settle();
    expect(screen.getByText(/this file was removed/i)).toBeInTheDocument();
    expect(e.container.querySelector('.ed-toolbar')).toBeNull();
  });

  it('comes after a conflict, which locks it', async () => {
    const e = await openApp();
    type(e, '!');
    await externalWrite('/a.md', 'theirs');
    const order = screen.getByRole('alertdialog').compareDocumentPosition(tools()!);
    expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(undoButton());
    expect(e.text()).toBe('file A!');
    fireEvent.click(screen.getByRole('button', { name: /keep mine/i }));
    await settle();
    fireEvent.click(undoButton());
    expect(e.text()).toBe('file A');
  });

  it('comes after the read-only note, and still selects all', async () => {
    const e = await openApp();
    await e.show(() => (host.mounts = [own, tree('one', '/wt', 'ro')]));
    const order = screen.getByRole('note').compareDocumentPosition(tools()!);
    expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('button', { name: /Select all/ }));
    expect(e.view.state.selection.main.to).toBe('file A'.length);
  });
});

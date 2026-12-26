// IR-236 — "Duplicate file…" in the whole app, over the real functions of the SDK. Only what is
// under them is a fake: the host's answers (`siblingHost.ts`) and the working tree.
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { undo, undoDepth } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { host, mountAs, resetHost } from './test/fakeHost';
import { siblings } from './test/siblingHost';

vi.mock('@immediately-run/sdk/sandboxUtils', async () => (await import('./test/fakeHost')).sandboxUtils);
vi.mock('@immediately-run/sdk/ready', async () => (await import('./test/fakeHost')).ready);
vi.mock('@immediately-run/sdk', async (original) => (await import('./test/siblingHost')).withSiblings(original));
vi.mock('./fs/mountFs', async () => (await import('./test/fakeHost')).mountFs);

import App from './App';
import { ANSWER_TIMEOUT_MS } from './chrome/duplicate/useDuplicate';

const EN = '/locales/en.json';
const settle = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = async (name: string | RegExp) => {
  fireEvent.click(button(name));
  await settle();
};
const field = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Name of the copy' });
const title = () => screen.queryByRole('dialog') && screen.getByRole('heading').textContent;
const alert = () => within(screen.getByRole('dialog')).getAllByRole('alert')[0].textContent;
const sent = (kind: string) => host.calls.filter((call) => call.startsWith(kind));
const later = () => {
  let go!: () => void;
  const until = new Promise<void>((resolve) => (go = resolve));
  return { until, go: async () => (go(), settle()) };
};

async function open() {
  const r = render(<App />);
  await settle();
  const view = () => EditorView.findFromDOM(r.container)!;
  const show = async () => {
    r.rerender(<App />);
    await settle();
  };
  return {
    view,
    show,
    text: () => view().state.doc.toString(),
    type: (insert: string) =>
      act(() => view().dispatch({ changes: { from: view().state.doc.length, insert }, userEvent: 'input.type' })),
    /** Up to the dialog, which is open then. */
    duplicate: async () => {
      await press('More');
      await press(/^Duplicate file/);
      expect(field()).toBeVisible();
    },
    create: async (name: string) => {
      fireEvent.change(field(), { target: { value: name } });
      await press('Create copy');
    },
  };
}
type Editor = Awaited<ReturnType<typeof open>>;
const withCopy = async (name = 'fr.json'): Promise<Editor> => {
  const editor = await open();
  await editor.duplicate();
  await editor.create(name);
  expect(title()).toBe(`Created locales/${name}`);
  return editor;
};
const changeOutside = async (path: string, text: string) => {
  host.files.set(`/wt${path}`, text);
  act(() => host.fsListeners.forEach((listener) => listener({ paths: [path], epoch: 1 })));
  await settle();
};
/** The host shows another working tree in the same place. */
const switchTree = (files: Record<string, string>, session = 'two') => {
  siblings.session = session;
  host.mounts = [{ id: 'two', type: 'worktree', path: '/wt', mode: 'rw' }];
  host.files = new Map(Object.entries(files).map(([path, text]) => [`/wt${path}`, text]));
};

beforeEach(() => {
  vi.useFakeTimers();
  siblings.reset();
  resetHost({ [EN]: '{"a":1}\n', '/notes.md': 'notes' });
  return () => vi.useRealTimers();
});

describe('a copy of what is on the screen', () => {
  it('holds an edit that is not saved, in the format of the file, and leaves the editor where it was', async () => {
    host.files.set(`/wt${EN}`, '\ufeff{"a":1}\r\n');
    const editor = await open();
    editor.type('last line\n');
    await press('More');
    host.calls = [];
    fireEvent.click(button(/^Duplicate file/));
    await settle();
    fireEvent.change(field(), { target: { value: 'fr.json' } });
    fireEvent.click(button('Create copy'));
    await settle();
    expect([...siblings.created]).toEqual([
      ['/locales/fr.json', new TextEncoder().encode('\ufeff{"a":1}\r\nlast line\r\n')],
    ]);
    // The original is not saved for it. Its own save comes when it is due.
    expect(sent('write')).toEqual([]);
    expect(host.files.get(`/wt${EN}`)).toBe('\ufeff{"a":1}\r\n');
    await settle(1000);
    expect(sent('write')).toEqual([`write /wt${EN}`]);

    expect(title()).toBe('Created locales/fr.json');
    expect(screen.getByText(/You are still editing/)).toHaveTextContent('en.json');
    expect(sent('open')).toEqual([]);
    await press('Close');
    expect(title()).toBeNull();
    expect(editor.text()).toBe('{"a":1}\nlast line\n');
    expect(undoDepth(editor.view().state)).toBe(1);
  });

  it.each([
    ['an empty file', ''],
    ['one without a last newline', 'x'],
  ])('is made of %s', async (_, text) => {
    host.files.set(`/wt${EN}`, text);
    await withCopy();
    expect(siblings.created.get('/locales/fr.json')).toEqual(new TextEncoder().encode(text));
  });

  it('does not get what comes after Create copy', async () => {
    const editor = await open();
    await editor.duplicate();
    const { until, go } = later();
    siblings.hold = { method: 'prepareSibling', until };
    await editor.create('fr.json');
    await changeOutside(EN, 'by an agent');
    expect(editor.text()).toBe('by an agent');
    await go();
    expect(title()).toBe('Created locales/fr.json');
    expect(host.files.get('/wt/locales/fr.json')).toBe('{"a":1}\n');
  });

  it('is agreed on again if the text changes while it is named', async () => {
    const editor = await open();
    await editor.duplicate();
    await changeOutside(EN, 'by an agent');
    await editor.create('fr.json');
    expect(sent('createSibling')).toEqual([]);
    await press('Copy it as it is now');
    await press('Create copy');
    expect(host.files.get('/wt/locales/fr.json')).toBe('by an agent');
  });

  it('gets a name that is free, and never replaces a file', async () => {
    host.files.set('/wt/locales/en copy.json', 'theirs');
    const editor = await open();
    await editor.duplicate();
    expect(field()).toHaveValue('en copy 2.json');
    await editor.create('en copy.json');
    expect(alert()).toMatch(/already used/);
    expect(host.files.get('/wt/locales/en copy.json')).toBe('theirs');
  });

  it('is suggested also when the folder cannot be listed in time', async () => {
    const { mountFs } = await import('./test/fakeHost');
    const list = vi.spyOn(mountFs, 'listNames').mockReturnValue(new Promise(() => {}));
    await open();
    await press('More');
    await press(/^Duplicate file/);
    expect(title()).toBeNull();
    await settle(500);
    expect(field()).toHaveValue('en copy.json');
    list.mockRestore();
  });

  it('is refused with the limit, before it is sent', async () => {
    host.files.set(`/wt${EN}`, 'x'.repeat(101));
    const editor = await open();
    await editor.duplicate();
    await editor.create('fr.json');
    expect(alert()).toMatch(/^The file is too large to copy\. The limit is .* MB\.$/);
    expect(sent('createSibling')).toEqual([]);
  });
});

describe('opening the copy', () => {
  it('saves the original first, and the copy has a history of its own', async () => {
    const editor = await open();
    editor.type('more');
    await editor.duplicate();
    await editor.create('fr.json');
    host.calls = [];
    await press('Open copy');
    expect(host.calls.slice(0, 2)).toEqual([`write /wt${EN}`, 'openSibling']);
    expect(host.files.get(`/wt${EN}`)).toBe('{"a":1}\nmore');
    await editor.show();
    expect(title()).toBeNull();
    expect(host.activeFile).toBe('/locales/fr.json');
    expect(editor.text()).toBe('{"a":1}\nmore');
    expect(undoDepth(editor.view().state)).toBe(0);
    expect(button('More')).toHaveFocus();
    editor.type('!');
    act(() => void undo(editor.view()));
    await settle(1000);
    expect(host.files.get(`/wt${EN}`)).toBe('{"a":1}\nmore');
  });

  it('stays in the original if that cannot be saved, and makes no second copy', async () => {
    const editor = await withCopy();
    host.writeError = new Error('the disk is full');
    editor.type('more');
    await press('Open copy');
    expect(alert()).toBe('The copy was not opened. The original could not be saved: the disk is full');
    expect(title()).toBe('Created locales/fr.json');
    expect(host.activeFile).toBe(EN);
    expect(sent('openSibling')).toEqual([]);
    host.writeError = null;
    await press('Open copy');
    expect(host.activeFile).toBe('/locales/fr.json');
    expect(sent('createSibling')).toHaveLength(1);
  });

  it('stays in the original if that changes during the save, and can be tried again', async () => {
    const { mountFs } = await import('./test/fakeHost');
    const editor = await withCopy();
    editor.type('more');
    const { until, go } = later();
    const write = vi.spyOn(mountFs, 'writeFileText').mockImplementationOnce(() => until);
    await press('Open copy');
    editor.type('and more');
    await go();
    write.mockRestore();
    expect(alert()).toMatch(/^The original changed while/);
    expect(sent('openSibling')).toEqual([]);
    await press('Open copy');
    expect(host.files.get(`/wt${EN}`)).toBe('{"a":1}\nmoreand more');
    expect(host.activeFile).toBe('/locales/fr.json');
  });

  it('cannot be closed until the host answers, which it need not do for ever', async () => {
    const editor = await withCopy();
    siblings.lose = 'openSibling';
    await press('Open copy');
    await press('Close');
    expect(fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))).toBe(false);
    expect(title()).toBe('Created locales/fr.json');
    await settle(ANSWER_TIMEOUT_MS);
    expect(alert()).toBe('There was no answer. The editor may still switch to the copy.');
    await press('Close');
    expect(title()).toBeNull();
    // It did switch.
    await editor.show();
    expect(editor.text()).toBe('{"a":1}\n');
    expect(sent('setActive')).toEqual([]);
  });

  it('does not open another file with the name', async () => {
    await withCopy();
    siblings.entries.set('/locales/fr.json', 'theirs');
    await press('Open copy');
    expect(alert()).toMatch(/^The copy was changed or removed/);
    expect(screen.queryByRole('button', { name: 'Open copy' })).toBeNull();
    expect(host.activeFile).toBe(EN);
  });

  it('is not offered from another file, and is again from the first one', async () => {
    const editor = await withCopy();
    host.activeFile = '/notes.md';
    await editor.show();
    expect(screen.getByRole('dialog')).toHaveTextContent('Another file is open now. You can open the copy from Files.');
    expect(screen.queryByRole('button', { name: 'Open copy' })).toBeNull();
    host.activeFile = EN;
    await editor.show();
    await press('Open copy');
    expect(host.activeFile).toBe('/locales/fr.json');
  });

  it('works while the tree is read-only, but not with an edit that cannot be saved', async () => {
    const editor = await withCopy();
    editor.type('more');
    mountAs('ro');
    await editor.show();
    await press('Open copy');
    expect(alert()).toMatch(/could not be saved: the working tree is read-only/);
    expect(host.activeFile).toBe(EN);
  });
});

describe('a session that changes meanwhile', () => {
  it('ends with the tree, whatever the host still answers', async () => {
    const editor = await open();
    await editor.duplicate();
    const { until, go } = later();
    siblings.hold = { method: 'createSibling', until };
    await editor.create('fr.json');
    switchTree({ [EN]: 'other' });
    await editor.show();
    expect(title()).toBeNull();
    await go();
    expect(title()).toBeNull();
    expect([...siblings.created]).toEqual([]);
    expect(sent('openSibling')).toEqual([]);
    expect(editor.text()).toBe('other');
  });

  it('gets no text from the tree before, though the editor has yet to hear of the change', async () => {
    const editor = await open();
    await editor.duplicate();
    switchTree({ [EN]: 'other' }); // the app is not rendered
    await editor.create('fr.json');
    expect(sent('createSibling')).toEqual([]);
    expect([...host.files.keys()]).toEqual([`/wt${EN}`]);
    expect(screen.getByText(/^The open file/)).toBeVisible();
  });

  it('that becomes read-only creates nothing, before Create copy or after', async () => {
    const editor = await open();
    await editor.duplicate();
    mountAs('ro');
    await editor.show();
    await press('Copy it as it is now');
    await editor.create('fr.json');
    expect(alert()).toMatch(/^You can’t add files to this folder/);
    expect(sent('createSibling')).toEqual([]);

    mountAs('rw');
    await editor.show();
    await press('Copy it as it is now');
    const { until, go } = later();
    siblings.hold = { method: 'createSibling', until };
    await press('Create copy');
    mountAs('ro');
    await editor.show();
    await go();
    expect(alert()).toMatch(/^You can’t add files to this folder/);
    expect(field()).toHaveValue('fr.json');
    expect([...siblings.created]).toEqual([]);
  });

  it('is not one that lost the tree for a moment', async () => {
    const editor = await withCopy();
    const { mounts } = host;
    host.mounts = [];
    await editor.show();
    expect(title()).toBe('Created locales/fr.json');
    host.mounts = mounts;
    await editor.show();
    await press('Open copy');
    expect(host.activeFile).toBe('/locales/fr.json');
  });

  it('is a new one if the tree comes back under another name', async () => {
    const editor = await open();
    const { mounts } = host;
    host.mounts = [];
    await editor.show();
    siblings.session = 'two';
    host.mounts = mounts;
    await editor.show();
    await editor.duplicate();
    await editor.create('fr.json');
    expect(title()).toBe('Created locales/fr.json');
  });

  it('is a new one after another file that never loaded', async () => {
    const { mountFs } = await import('./test/fakeHost');
    const editor = await open();
    const read = vi.spyOn(mountFs, 'readFileText').mockReturnValueOnce(new Promise(() => {}));
    host.activeFile = '/notes.md';
    await editor.show();
    siblings.session = 'two';
    host.activeFile = EN;
    await editor.show();
    read.mockRestore();
    await editor.duplicate();
    await editor.create('fr.json');
    expect(title()).toBe('Created locales/fr.json');
  });

  it('gets no dialog for a file that was left while the folder was listed', async () => {
    const { mountFs } = await import('./test/fakeHost');
    const list = vi.spyOn(mountFs, 'listNames').mockReturnValue(new Promise(() => {}));
    const editor = await open();
    await press('More');
    await press(/^Duplicate file/);
    host.activeFile = '/notes.md';
    await editor.show();
    await settle(500);
    expect(title()).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Can’t duplicate right now');
    list.mockRestore();
  });
});

describe('a reply that is lost', () => {
  it('is asked for by the id of the host', async () => {
    siblings.lose = 'createSibling';
    const editor = await open();
    await editor.duplicate();
    await editor.create('fr.json');
    await settle(ANSWER_TIMEOUT_MS);
    expect(title()).toBe('Created locales/fr.json');
    expect(sent('createSibling')).toHaveLength(1);
    await press('Open copy');
    expect(host.activeFile).toBe('/locales/fr.json');
  });

  it('proves nothing if the host has forgotten the operation, whatever has the name', async () => {
    siblings.lose = 'createSibling';
    const editor = await open();
    await editor.duplicate();
    await editor.create('fr.json');
    siblings.receipts.clear();
    await settle(ANSWER_TIMEOUT_MS);
    expect(title()).toBe('Copy status unknown');
    expect(host.files.has('/wt/locales/fr.json')).toBe(true);
    expect(screen.queryByRole('button', { name: /Open|Create/ })).toBeNull();
  });

  it('before anything was asked for leaves nothing to come later', async () => {
    const editor = await open();
    await editor.duplicate();
    const { until, go } = later();
    siblings.hold = { method: 'prepareSibling', until };
    await editor.create('fr.json');
    await settle(ANSWER_TIMEOUT_MS);
    expect(alert()).toBe('The copy could not be saved. There was no answer, and nothing was created.');
    expect(field()).toHaveValue('fr.json');
    siblings.hold = null;
    await go();
    expect(sent('createSibling')).toEqual([]);
    await press('Create copy');
    expect(sent('createSibling')).toHaveLength(1);
    expect(title()).toBe('Created locales/fr.json');
  });
});

describe('where it cannot be done', () => {
  const refusal = async () => {
    await press('More');
    const entry = button(/^Duplicate file/);
    fireEvent.click(entry);
    await settle();
    expect(title()).toBeNull();
    expect(sent('createSibling')).toEqual([]);
    return [entry.getAttribute('aria-disabled'), entry.title, screen.getByRole('status').textContent?.trim()];
  };
  const says = (words: string) => ['true', words, words];

  it.each([
    ['a host from before it', () => (siblings.old = true), 'Can’t duplicate: files can’t be added safely here'],
    ['a tree that cannot promise it', () => (siblings.refuse = 'unsupported'), 'Can’t duplicate: files can’t be added safely here'],
    ['a file that was handed over by itself', () => (siblings.refuse = 'forbidden'), 'Can’t duplicate: you can’t add files to this folder'],
    ['a read-only tree', () => mountAs('ro'), 'Can’t duplicate: this file is read-only'],
  ])('says so: %s', async (_, arrange, words) => {
    arrange();
    await open();
    expect(await refusal()).toEqual(says(words));
  });

  it('says so in a conflict, and works once a version is chosen', async () => {
    const editor = await open();
    editor.type('mine');
    await changeOutside(EN, 'theirs');
    expect(await refusal()).toEqual(says('Can’t duplicate until you choose a version of this file'));
    await press(/Keep mine/);
    await editor.duplicate();
    await editor.create('fr.json');
    expect(host.files.get('/wt/locales/fr.json')).toBe('{"a":1}\nmine');
  });

  it('is asked again for each file, and when a tree can be written to again', async () => {
    siblings.refuse = 'unsupported';
    const editor = await open();
    siblings.refuse = null;
    host.activeFile = '/notes.md';
    await editor.show();
    mountAs('ro');
    await editor.show();
    mountAs('rw');
    await editor.show();
    expect(sent('prepareSibling')).toEqual(['prepareSibling /locales/en.json', 'prepareSibling /notes.md', 'prepareSibling /notes.md']);
    await editor.duplicate();
    editor.type('more');
    expect(sent('prepareSibling')).toHaveLength(3);
  });

  it('is tried all the same after an answer that proves nothing', async () => {
    siblings.refuse = 'busy';
    const editor = await open();
    siblings.refuse = null;
    await editor.duplicate();
    await editor.create('fr.json');
    expect(title()).toBe('Created locales/fr.json');
  });
});

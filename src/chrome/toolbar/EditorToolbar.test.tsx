// IR-229 — the toolbar over a real editor view. What only a browser does (focus trap,
// Escape, focus given back, layout) was checked in Chromium; see the pull request.
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DocumentAccess, DocumentIdentity } from '../../core/documentIdentity';
import { CodeMirrorView } from '../../editor/CodeMirrorView';
import { DocumentCommands } from '../../editor/documentCommands';
import type { ToolbarFeature, ToolbarHost } from './feature';
import { EditorToolbar } from './EditorToolbar';

const slots = vi.hoisted(() => ({
  find: null as ToolbarFeature | null,
  duplicate: null as ToolbarFeature | null,
  host: null as ToolbarHost | null,
}));
vi.mock('../find/useFindFeature', () => ({
  useFindFeature: (host: ToolbarHost) => {
    slots.host = host;
    return slots.find;
  },
}));
vi.mock('../duplicate/useDuplicateFeature', () => ({ useDuplicateFeature: () => slots.duplicate }));

// jsdom lays nothing out; CodeMirror asks for these when it draws a focused selection.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

const doc = (generation: number): DocumentIdentity => ({ epoch: 1, mount: 'one', path: '/posts/a.md', generation });

function open(first: { access?: DocumentAccess } = {}) {
  const commands = new DocumentCommands();
  let props = { access: 'edit' as DocumentAccess, identity: doc(1), ...first };
  const ui = () => (
    <StrictMode>
      <EditorToolbar commands={commands} path={props.identity.path} />
      <CodeMirrorView
        path={props.identity.path}
        doc="one two"
        commands={commands}
        theme="dark"
        errors={[]}
        selection={null}
        onChange={() => {}}
        {...props}
      />
    </StrictMode>
  );
  const r = render(ui());
  const view = EditorView.findFromDOM(r.container)!;
  return {
    view,
    commands,
    text: () => view.state.doc.toString(),
    type: (insert: string) =>
      act(() => view.dispatch({ changes: { from: view.state.doc.length, insert }, userEvent: 'input.type' })),
    set: (next: Partial<typeof props>) => {
      props = { ...props, ...next };
      r.rerender(ui());
    },
    unmount: r.unmount,
  };
}
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = (name: string | RegExp) => fireEvent.click(button(name));
const said = () => screen.getByRole('status').textContent;
const menu = () => screen.queryByRole('dialog', { name: 'More' });
const openMenu = () => {
  press('More');
  return within(menu()!);
};

afterEach(() => {
  slots.find = slots.duplicate = slots.host = null;
});

describe('Undo and Redo', () => {
  it('work on the document as deep as its history goes, and say what they did', () => {
    const e = open();
    expect(button('Undo')).toHaveAttribute('aria-disabled', 'true');
    e.type('!');
    expect(button('Undo')).toHaveAttribute('aria-disabled', 'false');
    expect(button('Undo')).toHaveAttribute('title', 'Undo (Ctrl+Z)');
    expect(button('Redo')).toHaveAttribute('title', 'Nothing to redo');

    press('Undo');
    expect(e.text()).toBe('one two');
    expect(said()).toBe('Undone\u00a0');
    expect(button('Undo')).toHaveAttribute('aria-disabled', 'true');
    press('Redo');
    expect(e.text()).toBe('one two!');
    expect(said()).toBe('Redone');
  });

  it('say the same thing again when it happens again', () => {
    const e = open();
    e.type('!');
    press('Redo');
    const first = said();
    press('Redo');
    expect(said()).not.toBe(first);
    expect(said()?.trim()).toBe(first?.trim());
  });

  it.each([
    ['read-only', 'Can’t undo: this file is read-only'],
    ['conflict', 'Can’t undo until you choose a version of this file'],
  ] as const)('keep their place and explain themselves while the document is %s', (access, why) => {
    const e = open();
    e.type('!');
    e.set({ access });
    expect(button('Undo')).toHaveAttribute('aria-disabled', 'true');
    expect(button('Undo')).toHaveAttribute('title', why);
    press('Undo');
    expect(e.text()).toBe('one two!');
    expect(said()?.trim()).toBe(why);
    e.set({ access: 'edit' });
    press('Undo');
    expect(e.text()).toBe('one two');
  });

  it('claim nothing when the document refuses, as it does during composition', () => {
    const e = open();
    e.type('!');
    vi.spyOn(e.view, 'composing', 'get').mockReturnValue(true);
    press('Undo');
    expect(e.text()).toBe('one two!');
    expect(said()?.trim()).toBe('Can’t undo right now');
  });

  it('leave the focus in the text when pressed with a pointer', () => {
    open();
    expect(fireEvent.mouseDown(button('Undo'))).toBe(false);
    expect(fireEvent.mouseDown(button('Redo'))).toBe(false);
    // This one opens something, and gets the focus back.
    expect(fireEvent.mouseDown(button('More'))).toBe(true);
  });

  it('leave their keys to the text and to whatever field has the focus', () => {
    const e = open();
    e.type('!');
    for (const target of [document.body, button('Undo'), window]) {
      expect(fireEvent.keyDown(target, { key: 'z', keyCode: 90, ctrlKey: true })).toBe(true);
    }
    expect(e.text()).toBe('one two!');
  });
});

describe('More', () => {
  it('selects all the text, and puts the focus in it for the system’s own Copy', () => {
    const e = open();
    openMenu();
    press(/Select all/);
    expect(menu()).toBeNull();
    expect(e.view.state.selection.main).toMatchObject({ from: 0, to: 'one two'.length });
    expect(e.view.contentDOM).toHaveFocus();
    expect(said()?.trim()).toBe('All text selected');
  });

  it('does so where the text cannot be edited', () => {
    const e = open({ access: 'read-only' });
    openMenu();
    press(/Select all/);
    expect(e.view.state.selection.main.to).toBe('one two'.length);
    // jsdom focuses anything with a `contenteditable` attribute; a browser needs this.
    expect(e.view.contentDOM).toHaveAttribute('tabindex', '0');
  });

  it('has the focus on its button when it opens, which is where the browser returns it', async () => {
    open();
    expect(button('More')).toHaveAttribute('aria-expanded', 'false');
    openMenu();
    // Strict Mode closes the dialog once and opens it again; the event of that comes late.
    await act(async () => {});
    expect(button('More')).toHaveFocus();
    expect(button('More')).toHaveAttribute('aria-expanded', 'true');
  });

  it('closes on Close, on Escape and on a click beside it, and not on one inside', async () => {
    open();
    const items = openMenu();
    fireEvent.click(items.getByRole('list'));
    expect(menu()).not.toBeNull();
    press('Close');
    expect(menu()).toBeNull();

    openMenu();
    await act(async () => (menu() as HTMLDialogElement).close()); // what Escape does
    expect(menu()).toBeNull();

    openMenu();
    fireEvent.click(menu()!);
    expect(menu()).toBeNull();
  });

  it('closes when the document it was opened for is replaced, and stays closed', () => {
    const e = open();
    openMenu();
    e.set({ identity: doc(2) });
    expect(menu()).toBeNull();
    openMenu();
    e.set({ access: 'unavailable' });
    expect(menu()).toBeNull();
    // Nor does it open by itself when the same document comes back.
    e.set({ access: 'edit' });
    expect(menu()).toBeNull();
  });
});

it('shows no controls while there is no document to act on, and keeps the row', () => {
  const e = open();
  e.set({ access: 'unavailable' });
  expect(screen.queryAllByRole('button')).toEqual([]);
  expect(document.querySelector('.ed-toolbar')).toBeInTheDocument();
  e.set({ access: 'edit' });
  expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Undo', 'Redo', 'More']);
});

describe('the feature slots', () => {
  it('add controls before More, and entries in their groups', () => {
    const find = vi.fn();
    const duplicate = vi.fn(() => slots.host!.focusMore());
    slots.find = { controls: <button>Find</button>, entries: [{ label: 'Find in file', shortcut: 'Ctrl+F', run: find }] };
    slots.duplicate = { entries: [{ label: 'Duplicate file…', run: duplicate }], dialog: <p>its dialog</p> };
    open();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Undo', 'Redo', 'Find', 'More']);
    expect(screen.getByText('its dialog')).toBeInTheDocument();

    const items = openMenu();
    expect(items.getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Find in fileCtrl+F',
      'Select allCtrl+A',
      'Duplicate file…',
      'Close',
    ]);
    expect(items.getByRole('heading')).toHaveTextContent('File a.md');
    press('Duplicate file…');
    expect(menu()).toBeNull();
    expect(duplicate).toHaveBeenCalledWith(expect.objectContaining(doc(1)));
    expect(find).not.toHaveBeenCalled();
    expect(button('More')).toHaveFocus();
  });

  it('can take the place of the row, and speak through the same region', () => {
    slots.find = { bar: <input aria-label="Find" /> };
    open();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Find' })).toBeInTheDocument();
    act(() => slots.host!.announce('2 of 7'));
    expect(said()?.trim()).toBe('2 of 7');
  });
});

it('drops the labels when they do not fit, and brings them back', () => {
  let resized!: () => void;
  const observed: Element[] = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe = (element: Element) => void observed.push(element);
      disconnect() {}
    },
  );
  open();
  vi.unstubAllGlobals();
  const row = screen.getByRole('group', { name: 'Editing' });
  expect(observed).toEqual(expect.arrayContaining([row, ...row.children]));
  let room = 200;
  Object.defineProperty(row, 'clientWidth', { get: () => room });
  // 300 pixels with labels, 150 without.
  Object.defineProperty(row, 'scrollWidth', { get: () => (row.dataset.compact === 'true' ? 150 : 300) });
  resized();
  expect(row).toHaveAttribute('data-compact', 'true');
  resized();
  expect(row).toHaveAttribute('data-compact', 'true');
  room = 300;
  resized();
  expect(row).toHaveAttribute('data-compact', 'false');
  expect(button('Undo')).toHaveAccessibleName('Undo');
});

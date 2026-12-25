// IR-225 — undo, selection and prepared commands stay inside the document they belong to.
import { act, render } from '@testing-library/react';
import { redo, undo, undoDepth } from '@codemirror/commands';
import type { StateEffect, TransactionSpec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';
import type { DocumentAccess, DocumentIdentity } from '../core/documentIdentity';
import { CodeMirrorView, type CodeMirrorViewProps } from './CodeMirrorView';
import { DocumentCommands } from './documentCommands';

const doc = (n: number, path = '/src/a.md', mount = 'one'): DocumentIdentity => ({
  epoch: n,
  mount,
  path,
  generation: n,
});

function mountView(first: Partial<CodeMirrorViewProps> = {}) {
  const onChange = vi.fn();
  const commands = new DocumentCommands();
  let props: CodeMirrorViewProps = {
    path: '/src/a.md',
    identity: doc(1),
    doc: 'original A',
    access: 'edit',
    commands,
    theme: 'dark',
    errors: [],
    selection: null,
    onChange,
    ...first,
  };
  const r = render(<CodeMirrorView {...props} />);
  const view = EditorView.findFromDOM(r.container)!;
  return {
    ...r,
    view,
    onChange,
    commands,
    text: () => view.state.doc.toString(),
    type: (insert: string) =>
      act(() => {
        view.dispatch({
          changes: { from: view.state.doc.length, insert },
          selection: { anchor: view.state.doc.length + insert.length },
          userEvent: 'input.type',
        });
      }),
    set: (next: Partial<CodeMirrorViewProps>) => {
      props = { ...props, ...next };
      r.rerender(<CodeMirrorView {...props} />);
    },
    open: (identity: DocumentIdentity, text: string) => {
      props = { ...props, identity, path: identity.path, doc: text };
      r.rerender(<CodeMirrorView {...props} />);
    },
  };
}

describe('a new document starts a new history', () => {
  it('the review’s first experiment: undo after a switch does not bring back the old file', () => {
    const e = mountView();
    e.type(' edited');
    expect(undoDepth(e.view.state)).toBe(1);
    e.onChange.mockClear();

    e.open(doc(2, '/src/b.md'), 'file B');
    expect(e.text()).toBe('file B');
    expect(undoDepth(e.view.state)).toBe(0);
    expect(undo(e.view)).toBe(false);
    expect(redo(e.view)).toBe(false);
    expect(e.text()).toBe('file B');
    // Showing a file is not an edit: reporting it would write it back.
    expect(e.onChange).not.toHaveBeenCalled();
  });

  it('A → B → A: neither history nor selection returns with the first file', () => {
    const e = mountView();
    e.type(' edited');
    e.open(doc(2, '/src/b.md'), 'file B');
    e.open(doc(3), 'original A edited');
    expect(undoDepth(e.view.state)).toBe(0);
    expect(e.view.state.selection.main.head).toBe(0);
    expect(undo(e.view)).toBe(false);
  });

  it.each([
    ['another mount', doc(2, '/src/a.md', 'two')],
    ['a reload of the same file', { ...doc(1), generation: 2 }],
  ])('the same path and the same text under %s', (_name, identity) => {
    const e = mountView();
    e.type('!');
    e.onChange.mockClear();
    // Equal text is the case a comparison of the text cannot see.
    e.open(identity, 'original A!');
    expect(undoDepth(e.view.state)).toBe(0);
    expect(e.view.state.selection.main.head).toBe(0);
    expect(e.onChange).not.toHaveBeenCalled();
  });

  it('the first load reports no change', () => {
    expect(mountView().onChange).not.toHaveBeenCalled();
  });

  it('typing after a switch is reported once, and undo stops at the loaded text', () => {
    const e = mountView();
    e.open(doc(2, '/src/b.md'), 'file B');
    e.type('!');
    expect(e.onChange.mock.calls).toEqual([['file B!']]);
    act(() => void undo(e.view));
    expect(e.text()).toBe('file B');
    expect(undo(e.view)).toBe(false);
  });
});

describe('the same document keeps its history', () => {
  it('through a theme change, a resize and an access round trip', () => {
    const e = mountView();
    e.type(' edited');
    e.set({ theme: 'light' });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    e.set({ access: 'read-only' });
    e.set({ access: 'edit' });
    expect(undoDepth(e.view.state)).toBe(1);
    expect(e.view.state.selection.main.head).toBe('original A edited'.length);
    act(() => void undo(e.view));
    expect(e.text()).toBe('original A');
  });

  it('a late echo of the user’s own typing does not overwrite newer typing', () => {
    const e = mountView();
    e.type('1');
    e.type('2');
    e.set({ doc: 'original A1' });
    expect(e.text()).toBe('original A12');
    expect(undoDepth(e.view.state)).toBeGreaterThan(0);
  });

  it('a diagnostic jump still moves the caret, also together with a switch', () => {
    const e = mountView();
    e.type('\nsecond');
    e.set({ selection: { path: '/src/a.md', line: 1, nonce: 1 }, theme: 'light' });
    expect(e.view.state.selection.main.head).toBe(0);
    expect(undoDepth(e.view.state)).toBe(1);

    e.set({
      identity: doc(2, '/src/b.md'),
      path: '/src/b.md',
      doc: 'one\ntwo\nthree',
      selection: { path: '/src/b.md', line: 3, nonce: 2 },
    });
    expect(e.view.state.selection.main.head).toBe('one\ntwo\n'.length);
  });
});

describe('access', () => {
  const blocked: DocumentAccess[] = ['read-only', 'conflict', 'unavailable'];

  it.each(blocked)('%s stops every edit, a kept dispatch included', (access) => {
    const e = mountView();
    e.type(' edited');
    const kept = e.view.dispatch.bind(e.view);
    e.onChange.mockClear();
    e.set({ access });
    act(() => {
      kept({ changes: { from: 0, insert: 'x' } });
      kept({ changes: { from: 0, to: 3 }, selection: { anchor: 0 } });
    });
    expect(undo(e.view)).toBe(false);
    expect(e.text()).toBe('original A edited');
    expect(e.onChange).not.toHaveBeenCalled();
  });

  it('only a read-only tree takes the text field away', () => {
    const e = mountView();
    const editable = () => e.view.contentDOM.getAttribute('contenteditable');
    expect(editable()).toBe('true');
    e.set({ access: 'conflict' });
    expect(editable()).toBe('true');
    e.set({ access: 'read-only' });
    expect(editable()).toBe('false');
  });
});

describe('DocumentCommands', () => {
  it('reports the token, depths and selection, and tells its subscribers', () => {
    const e = mountView();
    const heard = vi.fn();
    const stop = e.commands.subscribe(heard);
    const before = e.commands.getSnapshot()!;
    expect(before).toMatchObject({ access: 'edit', undoDepth: 0, redoDepth: 0 });
    expect(before.token).toMatchObject(doc(1));
    // Stable between changes, as useSyncExternalStore requires.
    expect(e.commands.getSnapshot()).toBe(before);

    e.type('!');
    const after = e.commands.getSnapshot()!;
    expect(heard).toHaveBeenCalled();
    expect(after).toMatchObject({ undoDepth: 1, selection: { anchor: 11, head: 11 } });
    expect(after.token.revision).not.toBe(before.token.revision);

    act(() => void e.commands.undo(after.token));
    expect(e.commands.getSnapshot()).toMatchObject({ undoDepth: 0, redoDepth: 1 });
    act(() => void e.commands.redo(after.token));
    expect(e.text()).toBe('original A!');

    act(() => void e.commands.selectAll(after.token));
    expect(e.commands.getSnapshot()!.selection).toEqual({ anchor: 0, head: 11 });
    stop();
    heard.mockClear();
    e.type('?');
    expect(heard).not.toHaveBeenCalled();
  });

  it('applies a dispatch once, and not after any other edit', () => {
    const e = mountView();
    const { token } = e.commands.getSnapshot()!;
    const spec = { changes: { from: 0, insert: '>' } };
    let applied: boolean[] = [];
    act(() => {
      applied = [e.commands.dispatch(token, spec), e.commands.dispatch(token, spec)];
    });
    expect(applied).toEqual([true, false]);
    expect(e.text()).toBe('>original A');
  });

  it('refuses a token from before A → B → A for every command', () => {
    const e = mountView();
    e.type('!');
    const { token } = e.commands.getSnapshot()!;
    e.open(doc(2, '/src/b.md'), 'file B');
    e.open(doc(3), 'original A!');
    e.type('?');
    expect(e.commands.dispatch(token, { changes: { from: 0, insert: 'x' } })).toBe(false);
    expect(e.commands.dispatch(token, { selection: { anchor: 1 } })).toBe(false);
    expect(e.commands.undo(token)).toBe(false);
    expect(e.commands.redo(token)).toBe(false);
    expect(e.commands.selectAll(token)).toBe(false);
    expect(e.text()).toBe('original A!?');
  });

  it('refuses a token from before access was lost, even after it came back', () => {
    const e = mountView();
    const { token } = e.commands.getSnapshot()!;
    e.set({ access: 'conflict' });
    expect(e.commands.getSnapshot()!.access).toBe('conflict');
    expect(
      e.commands.dispatch(e.commands.getSnapshot()!.token, { changes: { from: 0, insert: 'x' } }),
    ).toBe(false);
    e.set({ access: 'edit' });
    expect(e.commands.dispatch(token, { changes: { from: 0, insert: 'x' } })).toBe(false);
    expect(e.text()).toBe('original A');
  });

  it('lets the selection move where editing is off', () => {
    const e = mountView({ access: 'read-only' });
    let moved = false;
    act(() => {
      moved = e.commands.dispatch(e.commands.getSnapshot()!.token, { selection: { anchor: 3 } });
    });
    expect(moved).toBe(true);
    expect(e.view.state.selection.main.head).toBe(3);
  });

  it('has nothing to act on while the document is unavailable or the view is gone', () => {
    const e = mountView();
    const { token } = e.commands.getSnapshot()!;
    e.set({ access: 'unavailable' });
    expect(e.commands.getSnapshot()).toBeNull();
    expect(e.commands.selectAll(token)).toBe(false);
    e.set({ access: 'edit' });
    e.unmount();
    expect(e.commands.getSnapshot()).toBeNull();
    expect(e.commands.undo(token)).toBe(false);
  });

  it('a second view of the same document does not accept the first one’s token', () => {
    const e = mountView();
    const { token } = e.commands.getSnapshot()!;
    e.unmount();
    const again = mountView({ commands: e.commands, doc: 'edited meanwhile' });
    expect(e.commands.dispatch(token, { changes: { from: 0, insert: 'x' } })).toBe(false);
    expect(again.text()).toBe('edited meanwhile');
  });

  it('does not touch the text while an input method is composing', () => {
    const e = mountView();
    e.type('!');
    const composing = vi.spyOn(e.view, 'composing', 'get').mockReturnValue(true);
    const { token } = e.commands.getSnapshot()!;
    expect(e.commands.dispatch(token, { changes: { from: 0, insert: 'x' } })).toBe(false);
    expect(e.commands.undo(token)).toBe(false);
    composing.mockReturnValue(false);
    act(() => void e.commands.undo(token));
    expect(e.text()).toBe('original A');
  });

  it('undoes and redoes on the first try while a phone’s keyboard holds the last word open', () => {
    const e = mountView();
    e.type('!');
    // As a browser does: leaving the text ends the composition.
    let open = false;
    vi.spyOn(e.view, 'composing', 'get').mockImplementation(() => open);
    e.view.contentDOM.addEventListener('blur', () => (open = false));
    act(() => e.view.focus());

    for (const [verb, text] of [['undo', 'original A'], ['redo', 'original A!']] as const) {
      open = true;
      act(() => void expect(e.commands[verb](e.commands.getSnapshot()!.token)).toBe(true));
      expect(e.text()).toBe(text);
      expect(e.view.contentDOM).toHaveFocus();
    }
  });

  it('leaves the composition and the focus alone when it cannot edit anyway', () => {
    const e = mountView({ access: 'read-only' });
    vi.spyOn(e.view, 'composing', 'get').mockReturnValue(true);
    const blur = vi.spyOn(e.view.contentDOM, 'blur');
    expect(e.commands.undo(e.commands.getSnapshot()!.token)).toBe(false);
    expect(blur).not.toHaveBeenCalled();
  });
});

// IR-274. jsdom has no layout, so these see only what the view is asked. That the same line
// stays on top was checked in a browser.
describe('the reader’s place', () => {
  const text = (lines: number) => Array.from({ length: lines }, (_, i) => `line ${i}`).join('\n');

  /** A view of 100 lines, the reader on the 51st, that notes in `asked` the lines it is to
   *  scroll to. */
  function read(height = 300) {
    const e = mountView({ doc: text(100) });
    const place = EditorView.scrollIntoView(e.view.state.doc.line(51).from);
    const calls: string[] = [];
    vi.spyOn(e.view.scrollDOM, 'clientHeight', 'get').mockReturnValue(height);
    vi.spyOn(e.view, 'elementAtHeight').mockImplementation(() => {
      calls.push('layout');
      return e.view.lineBlockAt(0);
    });
    vi.spyOn(e.view, 'scrollSnapshot').mockImplementation(() => {
      calls.push(`snapshot of ${e.view.state.doc.lines} lines`);
      return place;
    });
    const asked: string[] = [];
    const dispatch = e.view.dispatch.bind(e.view);
    vi.spyOn(e.view, 'dispatch').mockImplementation((...specs: unknown[]) => {
      for (const { effects } of specs as TransactionSpec[]) {
        const effect = effects as StateEffect<typeof place.value> | undefined;
        const head = effect?.value?.range?.head;
        if (head === undefined) continue;
        const { doc: now } = e.view.state;
        asked.push(head === now.length ? 'the end' : now.lineAt(head).text);
        expect(now.lineAt(head).from === head || head === now.length).toBe(true);
      }
      dispatch(...(specs as TransactionSpec[]));
    });
    e.view.scrollDOM.scrollTop = 500;
    return { ...e, calls, asked };
  }

  it.each([
    ['the same text', text(100), 'line 50'],
    ['a longer text', text(120), 'line 50'],
    ['a longer line further up', text(100).replace('line 3\n', 'line 3, and more\n'), 'line 50'],
    ['a shorter line further up', text(100).replace('line 3\n', '\n'), 'line 50'],
    ['fewer lines', text(10), 'the end'],
    ['an empty text', '', 'the end'],
  ])('is kept by a reload with %s', (_name, next, line) => {
    const e = read();
    e.open({ ...doc(1), generation: 2 }, next);
    // Asked of the old text once that has its layout, and used in the new one.
    expect(e.calls).toEqual(['layout', 'snapshot of 100 lines']);
    expect(e.asked).toEqual([line]);
    expect(e.view.scrollDOM.scrollTop).toBe(500);
  });

  it('is left to the browser in a hidden pane', () => {
    const e = read(0);
    e.open({ ...doc(1), generation: 2 }, text(120));
    expect(e.calls).toEqual([]);
    expect(e.view.scrollDOM.scrollTop).toBe(500);
  });

  it.each([
    ['another file', doc(2, '/src/b.md')],
    ['the same file, opened again', doc(2)],
  ])('is the start in %s', (_name, identity) => {
    const e = read();
    e.open(identity, text(120));
    expect(e.calls).toEqual([]);
    expect(e.view.scrollDOM.scrollTop).toBe(0);
  });
});

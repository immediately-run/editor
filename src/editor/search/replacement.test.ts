// IR-231 — what a replacement changes, that it is one step to undo, and that an outdated
// one changes nothing.
import { history, redo, undo, undoDepth } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DocumentIdentity } from '../../core/documentIdentity';
import { baseExtensions } from '../codemirrorSetup';
import { DocumentCommands } from '../documentCommands';
import { localeFile } from './matches.fixtures';
import { MatchScanner, type SearchOptions } from './matches';
import {
  applyReplacement,
  canUndoReplacement,
  nextToReplace,
  previewAll,
  previewOne,
  undoReplacement,
  type ReplacementInputs,
  type ReplacementPreview,
  type ReplacementReceipt,
} from './replacement';

const identity: DocumentIdentity = { epoch: 1, mount: 'one', path: '/fr.json', generation: 1 };
const views: EditorView[] = [];

afterEach(() => {
  while (views.length) views.pop()!.destroy();
  vi.restoreAllMocks();
});

function open(doc: string, extensions = [baseExtensions]) {
  const commands = new DocumentCommands();
  const edits = vi.fn();
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      extensions: [
        ...extensions,
        EditorView.updateListener.of((update) => {
          if (update.docChanged) edits(update.state.doc.toString());
          if (update.docChanged || update.selectionSet) commands.changed(update.view, update.docChanged);
        }),
      ],
    }),
  });
  views.push(view);
  commands.show(view, identity, 'edit');
  const scanner = new MatchScanner<NonNullable<ReturnType<typeof token>>>();
  function token() {
    return commands.getSnapshot()!.token;
  }
  return {
    view,
    commands,
    edits,
    text: () => view.state.doc.toString(),
    selected: () => {
      const { from, to } = view.state.selection.main;
      return [from, to];
    },
    select: (anchor: number, head = anchor) => view.dispatch({ selection: { anchor, head } }),
    type: (insert: string) => {
      const at = view.state.selection.main.head;
      view.dispatch({
        changes: { from: at, insert },
        selection: { anchor: at + insert.length },
        userEvent: 'input.type',
      });
    },
    scan: (query: string, options: Partial<SearchOptions> = {}) =>
      scanner.scan({ text: view.state.doc.toString(), token: token(), query, ...options }),
    apply: (preview: ReplacementPreview | null, inputs?: Partial<ReplacementInputs>) =>
      preview && applyReplacement(commands, preview, { ...preview.inputs, ...inputs }),
  };
}

const list = (ranges: Iterable<{ from: number; to: number }>) =>
  [...ranges].map(({ from, to }) => [from, to]);

describe('replace all', () => {
  it('replaces a with aa in "a a" exactly twice, not what it inserted', async () => {
    const e = open('a a');
    const preview = previewAll(await e.scan('a'), 'aa')!;
    expect(list(preview.ranges)).toEqual([
      [0, 1],
      [2, 3],
    ]);
    expect(e.apply(preview)).toMatchObject({ action: 'all', count: 2, end: 5 });
    expect(e.text()).toBe('aa aa');
  });

  it('an empty replacement deletes, also matches that touch', async () => {
    const e = open('aaab a');
    expect(e.apply(previewAll(await e.scan('a'), ''))).toMatchObject({ count: 4 });
    expect(e.text()).toBe('b ');
  });

  it('inserts dollar signs, backslashes and placeholders as they are', async () => {
    const replacement = String.raw`$1 $& $$ \n \\ {name} %s`;
    const e = open('x-x');
    e.apply(previewAll(await e.scan('x'), replacement));
    expect(e.text()).toBe(`${replacement}-${replacement}`);
  });

  it('leaves out matches that already read like the replacement', async () => {
    const e = open('save Save SAVE');
    const preview = previewAll(await e.scan('save'), 'Save')!;
    expect(list(preview.ranges)).toEqual([
      [0, 4],
      [10, 14],
    ]);
    expect(e.apply(preview)!.count).toBe(2);
    expect(e.text()).toBe('Save Save Save');
    expect(previewAll(await e.scan('save'), 'Save')).toBeNull();
  });

  it('counts the other encoding of é as a change', async () => {
    const e = open('caf\u00e9 cafe\u0301');
    const preview = previewAll(await e.scan('caf\u00e9'), 'caf\u00e9')!;
    expect(list(preview.ranges)).toEqual([[5, 10]]);
  });

  it('one undo restores text and selection and keeps the typing before it; one redo repeats it', async () => {
    const e = open('one two one');
    e.select(11);
    e.type('!');
    e.select(4, 7);
    const depth = undoDepth(e.view.state);

    e.apply(previewAll(await e.scan('one'), 'three'));
    expect(e.text()).toBe('three two three!');
    expect(undoDepth(e.view.state)).toBe(depth + 1);

    undo(e.view);
    expect(e.text()).toBe('one two one!');
    expect(e.selected()).toEqual([4, 7]);
    redo(e.view);
    expect(e.text()).toBe('three two three!');
    undo(e.view);
    undo(e.view);
    expect(e.text()).toBe('one two one');
  });

  it('typing right after it is a step of its own', async () => {
    // Without a pause between them, CodeMirror would join adjacent edits.
    const e = open('a', [history({ newGroupDelay: 1e6, joinToEvent: () => true })]);
    e.select(1);
    e.type('b');
    e.apply(previewAll(await e.scan('ab'), 'c'));
    e.type('d');
    expect(e.text()).toBe('cd');
    undo(e.view);
    expect(e.text()).toBe('c');
    undo(e.view);
    expect(e.text()).toBe('ab');
  });

  it('is one change to the document, for thousands of matches too', async () => {
    const text = localeFile();
    const e = open(text);
    const preview = previewAll(await e.scan('e', { matchCase: true }), '€€')!;
    expect(preview.ranges.length).toBeGreaterThan(50_000);
    expect(e.apply(preview)!.count).toBe(preview.ranges.length);
    expect(e.edits).toHaveBeenCalledTimes(1);
    expect(e.text().length).toBe(text.length + preview.ranges.length);
    undo(e.view);
    expect(e.text() === text).toBe(true);
  });
});

describe('replace one', () => {
  it('visits each match of "a a" once and then none, although the text is full of a', async () => {
    const e = open('a a');
    let receipt: ReplacementReceipt | null = null;
    let next: number | null = 0;
    const visited: number[] = [];
    while (next !== null && visited.length < 5) {
      const scan = await e.scan('a');
      visited.push(next);
      receipt = e.apply(previewOne(scan, next, 'aa', receipt))!;
      next = nextToReplace(await e.scan('a'), receipt);
    }
    // The second is the third `a` of "aa a".
    expect(visited).toEqual([0, 2]);
    expect(e.text()).toBe('aa aa');
  });

  it('replaces exactly that match and puts the cursor behind what it inserted', async () => {
    const e = open('one one one');
    e.select(4, 7);
    const receipt = e.apply(previewOne(await e.scan('one'), 1, 'three'))!;
    expect(e.text()).toBe('one three one');
    expect(e.selected()).toEqual([9, 9]);
    expect(list(receipt.remaining)).toEqual([
      [0, 3],
      [10, 13],
    ]);
    undo(e.view);
    expect(e.selected()).toEqual([4, 7]);
  });

  it('goes on after the inserted text and starts again from the top once', async () => {
    const e = open('x x x');
    const first = e.apply(previewOne(await e.scan('x'), 1, 'xy'))!;
    const scan = await e.scan('x');
    expect(nextToReplace(scan, first)).toBe(2);
    const second = e.apply(previewOne(scan, 2, 'xy', first))!;
    const again = await e.scan('x');
    expect(nextToReplace(again, second)).toBe(0);
    const third = e.apply(previewOne(again, 0, 'xy', second))!;
    expect(e.text()).toBe('xy xy xy');
    expect(nextToReplace(await e.scan('x'), third)).toBeNull();
  });

  it('skips matches that already read like the replacement', async () => {
    const e = open('save Save save');
    const scan = await e.scan('save');
    expect(previewOne(scan, 1, 'Save')).toBeNull();
    const first = e.apply(previewOne(scan, 0, 'Save'))!;
    const rescan = await e.scan('save');
    expect(nextToReplace(rescan, first)).toBe(2);
    const second = e.apply(previewOne(rescan, 2, 'Save', first))!;
    expect(nextToReplace(await e.scan('save'), second)).toBeNull();
  });

  it('does not go to a match that the change next to it ended', async () => {
    // The inserted accent joins the e before it.
    const e = open('ex e');
    const first = e.apply(previewOne(await e.scan('x'), 0, '\u0301'))!;
    expect(nextToReplace(await e.scan('x'), first)).toBeNull();

    const f = open('aba');
    const receipt = f.apply(previewOne(await f.scan('a'), 0, ''))!;
    expect(list(receipt.remaining)).toEqual([[1, 2]]);

    const g = open('ee e');
    const accent = g.apply(previewOne(await g.scan('e'), 1, '\u0301'))!;
    const scan = await g.scan('e');
    expect(nextToReplace(scan, accent)).toBe(0);
    expect(scan.status === 'complete' && scan.matches.at(0)).toEqual({ from: 3, to: 4 });
  });

  it('does not go to a match that deleting has just made', async () => {
    const e = open('aabb');
    const receipt = e.apply(previewOne(await e.scan('ab'), 0, ''))!;
    expect(e.text()).toBe('ab');
    expect(nextToReplace(await e.scan('ab'), receipt)).toBeNull();
  });

  it('a user who goes to an inserted match starts over from there', async () => {
    const e = open('a');
    const receipt = e.apply(previewOne(await e.scan('a'), 0, 'aa'))!;
    const scan = await e.scan('a');
    expect(nextToReplace(scan, receipt)).toBeNull();
    const again = e.apply(previewOne(scan, 0, 'b', receipt))!;
    expect(e.text()).toBe('ba');
    expect(nextToReplace(await e.scan('a'), again)).toBe(0);
  });

  it('has no preview for a match that is not there', async () => {
    const scan = await open('a').scan('a');
    expect(previewOne(scan, 1, 'b')).toBeNull();
    expect(previewOne(scan, -1, 'b')).toBeNull();
  });

  it('counts a pasted Windows line end as the one character it becomes', async () => {
    const e = open('a,b,c');
    const receipt = e.apply(previewOne(await e.scan(','), 0, '\r\n'))!;
    expect(e.text()).toBe('a\nb,c');
    expect(receipt.end).toBe(2);
    expect(nextToReplace(await e.scan(','), receipt)).toBe(0);
  });
});

describe('an outdated replacement changes nothing', () => {
  async function prepared() {
    const e = open('one two one');
    const preview = previewAll(await e.scan('one'), 'three')!;
    return { ...e, preview };
  }

  it('the text changed, even with as many matches as before', async () => {
    const e = await prepared();
    e.view.dispatch({ changes: { from: 3, to: 7, insert: '' } });
    e.edits.mockClear();
    expect(e.text()).toBe('one one');
    expect(e.apply(e.preview)).toBeNull();
    expect(e.edits).not.toHaveBeenCalled();
  });

  it.each([
    ['query', { query: 'two' }],
    ['replacement', { replacement: 'four' }],
    ['match case', { matchCase: true }],
    ['whole word', { wholeWord: true }],
    ['locale', { locale: 'tr' }],
  ])('the user changed the %s', async (_, inputs) => {
    const e = await prepared();
    expect(e.apply(e.preview, inputs)).toBeNull();
    expect(e.edits).not.toHaveBeenCalled();
    // An option left out is the same as one that is off.
    expect(e.apply(e.preview, { matchCase: false, wholeWord: false })).not.toBeNull();
  });

  it('the scan did not finish', async () => {
    const e = open('one');
    const running = e.scan('one');
    const latest = e.scan('one');
    const cancelled = await running;
    expect(cancelled.status).toBe('cancelled');
    expect(previewAll(cancelled, 'two')).toBeNull();
    expect(previewOne(cancelled, 0, 'two')).toBeNull();
    expect(previewAll(await latest, 'two')).not.toBeNull();
  });

  it('an input method is composing', async () => {
    const e = await prepared();
    const composing = vi.spyOn(e.view, 'composing', 'get').mockReturnValue(true);
    expect(e.apply(e.preview)).toBeNull();
    expect(e.edits).not.toHaveBeenCalled();
    composing.mockReturnValue(false);
    expect(e.apply(e.preview)).not.toBeNull();
  });

  it('editing was not allowed in between, although it is again', async () => {
    const e = await prepared();
    e.commands.setAccess('read-only');
    expect(e.apply(e.preview)).toBeNull();
    e.commands.setAccess('edit');
    expect(e.apply(e.preview)).toBeNull();
    expect(e.edits).not.toHaveBeenCalled();
  });

  it('another document is open', async () => {
    const e = await prepared();
    e.commands.show(e.view, { ...identity, epoch: 2, generation: 2 }, 'edit');
    expect(e.apply(e.preview)).toBeNull();
  });

  it('the scan was given some other text than the document has', async () => {
    const e = open('one\ntwo');
    const { token } = e.commands.getSnapshot()!;
    const scan = await new MatchScanner<typeof token>().scan({ text: 'one\r\ntwo', token, query: 'two' });
    expect(e.apply(previewAll(scan, 'three'))).toBeNull();
    expect(e.edits).not.toHaveBeenCalled();
  });
});

describe('the undo next to the result', () => {
  it('undoes the replacement once', async () => {
    const e = open('one two');
    const receipt = e.apply(previewAll(await e.scan('one'), 'three'))!;
    e.select(2);
    expect(canUndoReplacement(e.commands, receipt)).toBe(true);
    expect(undoReplacement(e.commands, receipt)).toBe(true);
    expect(e.text()).toBe('one two');
    expect(undoReplacement(e.commands, receipt)).toBe(false);
  });

  it('is gone after any other change, and after undo and redo', async () => {
    const e = open('one two');
    const receipt = e.apply(previewAll(await e.scan('one'), 'three'))!;
    e.type('x');
    const text = e.text();
    expect(canUndoReplacement(e.commands, receipt)).toBe(false);
    expect(undoReplacement(e.commands, receipt)).toBe(false);
    expect(e.text()).toBe(text);

    const second = e.apply(previewAll(await e.scan('two'), 'four'))!;
    undo(e.view);
    redo(e.view);
    expect(canUndoReplacement(e.commands, second)).toBe(false);
  });

  it('is gone while the document cannot be edited', async () => {
    const e = open('one two');
    const receipt = e.apply(previewAll(await e.scan('one'), 'three'))!;
    e.commands.setAccess('conflict');
    expect(undoReplacement(e.commands, receipt)).toBe(false);
    expect(e.text()).toBe('three two');
  });
});

describe('the excerpt', () => {
  const around = async (text: string, query: string, current = 0) =>
    previewAll(await open(text).scan(query), 'X', current)!.excerpt;

  it('is the line of the match', async () => {
    expect(await around('first\n  "a": "Save",\nlast', 'Save')).toEqual({
      cutBefore: false,
      lead: '  "a": "',
      match: 'Save',
      replacement: 'X',
      trail: '",',
      cutAfter: false,
    });
  });

  it('is of the current match, or the next one that changes', async () => {
    expect((await around('1a 2a 3a', 'a', 1)).lead).toBe('1a 2');
    expect((await around('1a 2X 3x', 'x', 0)).lead).toBe('1a 2X 3');
    // The current one is the last and stays: the first one that changes is shown.
    expect((await around('1x 2X', 'x', 1)).lead).toBe('1');
    expect((await around('1a', 'a', 7)).lead).toBe('1');
  });

  it('is cut to a readable length without splitting a character', async () => {
    const family = '👨‍👩‍👧‍👦';
    const excerpt = await around(family.repeat(10) + 'a' + family.repeat(10), 'a');
    expect(excerpt).toMatchObject({
      cutBefore: true,
      lead: family.repeat(4),
      trail: family.repeat(3),
      cutAfter: true,
    });
  });

  it('works for a match at a line break', async () => {
    expect(await around('\na', '\n')).toMatchObject({ lead: '', match: '\n', trail: 'a' });
  });
});

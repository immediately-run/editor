// IR-230 — Find over a real editor view, without its bar. A scan takes a few turns of the
// event loop, so `settle` waits for it, and leaving it out is a test of what happens before.
import { undo } from '@codemirror/commands';
import { EditorSelection, EditorState, type StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DocumentAccess, DocumentIdentity } from '../../core/documentIdentity';
import { baseExtensions } from '../codemirrorSetup';
import { DocumentCommands } from '../documentCommands';
import { Finder } from './finder';
import { localeFile } from './matches.fixtures';
import { searchExtension } from './searchPlace';

let latest: Finder;
const settle = async () => {
  do await new Promise((resolve) => setTimeout(resolve, 5));
  while (latest.getView()?.status === 'searching');
};

const scrolls: number[] = [];
const margins: number[] = [];
let disconnect = () => {};
/** What asks the view to scroll, and nothing else, has this type. */
const scrollType = (EditorView.scrollIntoView(0) as unknown as { type: object }).type;
const isScroll = (effect: StateEffect<unknown>) => (effect as unknown as { type: object }).type === scrollType;

const id = (epoch: number, generation = epoch): DocumentIdentity => ({ epoch, mount: 'one', path: '/a.md', generation });

function open(doc: string, selection: [number, number] = [0, 0]) {
  const commands = new DocumentCommands();
  const stateOf = (text: string, [anchor, head]: [number, number] = [0, 0]) =>
    EditorState.create({
      doc: text,
      selection: { anchor, head },
      extensions: [
        searchExtension,
        baseExtensions,
        EditorView.updateListener.of((u) => {
          for (const tr of u.transactions)
            for (const effect of tr.effects)
              if (isScroll(effect)) {
                const { range, yMargin } = effect.value as { range: { from: number }; yMargin: number };
                scrolls.push(range.from);
                margins.push(yMargin);
              }
          commands.changed(u.view, u.docChanged);
        }),
      ],
    });
  const view = new EditorView({ state: stateOf(doc, selection), parent: document.body });
  commands.show(view, id(1), 'edit');
  const finder = (latest = new Finder(commands));
  disconnect = finder.connect();
  return {
    view,
    commands,
    finder,
    load: (text: string, identity: DocumentIdentity, access: DocumentAccess = 'edit') => {
      view.setState(stateOf(text));
      commands.show(view, identity, access);
    },
    /** Opens Find and waits for `query`. */
    find: async (query: string) => {
      finder.open();
      finder.search({ query });
      await settle();
    },
    /** "2 of 7", or "- of 7" without a current match, or the status. */
    at: () => {
      const now = finder.getView();
      if (!now?.scan) return now?.status ?? 'closed';
      return `${now.current === null ? '-' : now.current + 1} of ${now.scan.matches.length}`;
    },
    selection: () => {
      const { anchor, head } = view.state.selection.main;
      return [anchor, head];
    },
    marks: () => [...view.contentDOM.querySelectorAll('.cm-found')].map((e) => e.textContent),
    currentMark: () => view.contentDOM.querySelector('.cm-found-current')?.textContent,
    type: (at: number, insert: string) =>
      view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length }, userEvent: 'input.type' }),
  };
}
type Editor = ReturnType<typeof open>;

const composing = (e: Editor, now: boolean) => vi.spyOn(e.view, 'composing', 'get').mockReturnValue(now);

afterEach(() => {
  // A search that is still running would answer in the next test.
  disconnect();
  scrolls.length = margins.length = 0;
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('looking for text', () => {
  it('starts at the cursor, goes both ways and wraps', async () => {
    const e = open('one two one two one', [4, 4]);
    await e.find('one');
    expect(e.at()).toBe('2 of 3');
    expect(e.marks()).toEqual(['one', 'one', 'one']);
    const steps: Array<['next' | 'previous', string, string | null]> = [
      ['next', '3 of 3', null],
      ['next', '1 of 3', 'next'],
      ['previous', '3 of 3', 'previous'],
      ['previous', '2 of 3', null],
    ];
    for (const [direction, at, wrapped] of steps) {
      e.finder.move(direction);
      expect(e.at()).toBe(at);
      expect(e.finder.getView()?.wrapped).toBe(wrapped);
    }
    expect(scrolls).toEqual([8, 16, 0, 16, 8]);
    // The selection has not moved in all this.
    expect(e.selection()).toEqual([4, 4]);
  });

  it('with no match does nothing, with one match stays there', async () => {
    const e = open('one two');
    await e.find('three');
    expect(e.at()).toBe('- of 0');
    e.finder.move('next');
    e.finder.move('previous');
    expect(e.at()).toBe('- of 0');
    expect(scrolls).toEqual([]);
    await e.find('two');
    e.finder.move('next');
    expect(e.at()).toBe('1 of 1');
    e.finder.move('previous');
    expect(e.at()).toBe('1 of 1');
  });

  it('clears the marks for an empty query, and does not move', async () => {
    const e = open('one two');
    await e.find('two');
    e.finder.search({ query: '' });
    expect(e.marks()).toEqual([]);
    await settle();
    expect(e.at()).toBe('empty');
    e.finder.move('next');
    expect(scrolls).toEqual([4]);
  });

  it('looks from where it started for as long as only the query changes', async () => {
    const e = open('c cab ca cab', [1, 1]);
    await e.find('c');
    expect(e.at()).toBe('2 of 4');
    await e.find('ca');
    expect(e.at()).toBe('1 of 3');
    e.finder.move('next');
    e.finder.move('next');
    await e.find('cab');
    expect(e.at()).toBe('2 of 2');
    await e.find('c');
    expect(e.at()).toBe('4 of 4');
  });

  it('looks for another word from the same place, not from where the last one was', async () => {
    const e = open('two one two');
    await e.find('one');
    await e.find('two');
    expect(e.at()).toBe('1 of 2');
  });

  it('has the options off at first', async () => {
    const e = open('Save saved save');
    await e.find('save');
    expect(e.at()).toBe('1 of 3');
    e.finder.search({ wholeWord: true });
    await settle();
    expect(e.at()).toBe('1 of 2');
    e.finder.search({ matchCase: true });
    await settle();
    expect(e.at()).toBe('1 of 1');
    expect(e.currentMark()).toBe('save');
  });

  it.each([
    ['a word', 'one two', [4, 7], 'two'],
    ['a word selected backwards', 'one two', [7, 4], 'two'],
    ['nothing', 'one two', [4, 4], ''],
    ['two lines', 'one\ntwo', [0, 7], ''],
  ] as const)('takes over a selection of %s', async (_, doc, selection, query) => {
    const e = open(doc, [...selection]);
    e.finder.open();
    expect(e.finder.getView()?.inputs.query).toBe(query);
    await settle();
    expect(e.at()).toBe(query ? '1 of 1' : 'empty');
  });

  it('keeps its query when it is asked for again', async () => {
    const e = open('one two');
    await e.find('one');
    e.view.dispatch({ selection: { anchor: 4, head: 7 } });
    e.finder.open();
    expect(e.finder.getView()?.inputs.query).toBe('one');
    expect(e.finder.getView()?.opened).toBeGreaterThan(1);
  });
});

describe('while the search is running', () => {
  it('a step waits for the result', async () => {
    const e = open('one one one');
    e.finder.open();
    e.finder.search({ query: 'one' });
    expect(e.at()).toBe('searching');
    e.finder.move('previous');
    await settle();
    expect(e.at()).toBe('3 of 3');
  });

  it('a step forward from a match that was not seen yet goes to that one', async () => {
    const e = open('one one one');
    e.finder.open();
    e.finder.search({ query: 'one' });
    e.finder.move('next');
    await settle();
    expect(e.at()).toBe('1 of 3');
  });

  it('nobody can take it for complete, and the marks of another query are gone', async () => {
    const e = open(localeFile(200_000));
    await e.find('e');
    await vi.waitFor(() => expect(e.finder.getView()?.scan?.matches.length).toBeGreaterThan(10_000));
    expect(e.marks().length).toBeGreaterThan(0);
    e.finder.search({ query: 'a' });
    expect(e.finder.getView()).toMatchObject({ status: 'searching', scan: null, current: null });
    expect(e.marks()).toEqual([]);
  });

  it('only the last query counts', async () => {
    const e = open('one two two');
    e.finder.open();
    e.finder.search({ query: 'one' });
    e.finder.search({ query: 'two' });
    await settle();
    expect(e.at()).toBe('1 of 2');
    expect(scrolls).toEqual([4]);
  });
});

describe('closing', () => {
  it('selects the current match', async () => {
    const e = open('one two one', [1, 1]);
    await e.find('one');
    expect(e.finder.close()).toBe(true);
    expect(e.selection()).toEqual([8, 11]);
    expect(e.marks()).toEqual([]);
    expect(e.at()).toBe('closed');
    expect(e.finder.close()).toBe(false);
  });

  it('without a match goes back to the old selection and scroll position, moved by edits', async () => {
    const e = open('one two three', [4, 7]);
    const back = vi.spyOn(e.view, 'scrollSnapshot').mockReturnValue(EditorView.scrollIntoView(4));
    await e.find('one');
    // Something other than the user's typing, like an Undo from Options.
    e.view.dispatch({ changes: { from: 0, insert: '>> ' } });
    await e.find('zzz');
    scrolls.length = 0;
    e.finder.close();
    expect(back).toHaveBeenCalledOnce();
    expect(scrolls).toEqual([7]);
    expect(e.selection()).toEqual([7, 10]);
  });

  describe('without a match, after a reload, goes back to the same line and column', () => {
    /** The search starts in the middle of "two", with that line on top. */
    const searching = async () => {
      const e = open('one\ntwo\nthree', [5, 7]);
      vi.spyOn(e.view, 'scrollSnapshot').mockReturnValue(EditorView.scrollIntoView(4));
      await e.find('three');
      return e;
    };
    const closed = async (e: Editor) => {
      await e.find('zzz');
      scrolls.length = 0;
      e.finder.close();
      return [scrolls, e.selection()];
    };

    it.each([
      ['the same text', 'one\ntwo\nthree', 4, [5, 7]],
      ['a longer line before it', 'one, and more\ntwo\nthree', 14, [15, 17]],
      ['a shorter line there', 'one\nt\nthree', 4, [5, 5]],
      ['fewer lines', 'one', 3, [3, 3]],
      ['no text', '', 0, [0, 0]],
    ])('in %s', async (_, text, line, selection) => {
      const e = await searching();
      e.load(text, id(1, 2));
      expect(await closed(e)).toEqual([[line], selection]);
    });

    it('also after two, the second before the first was searched, and an edit', async () => {
      const e = await searching();
      e.load('one, and more\ntwo\nthree', id(1, 2));
      e.load('1\ntwo\nthree', id(1, 3));
      e.view.dispatch({ changes: { from: 0, insert: '- ' } });
      expect(await closed(e)).toEqual([[4], [5, 7]]);
    });

    it('unless the user has gone elsewhere, before it or since', async () => {
      const e = await searching();
      e.load('one\ntwo\nthree', id(1, 2));
      e.view.dispatch({ selection: { anchor: 1 } });
      expect(await closed(e)).toEqual([[], [1, 1]]);

      const f = await searching();
      f.view.dispatch({ selection: { anchor: 1 } });
      f.load('one\ntwo\nthree', id(1, 2));
      // A reload puts the caret at the start, with or without a search.
      expect(await closed(f)).toEqual([[], [0, 0]]);
    });
  });

  describe('at a match, after a reload that makes a line before it longer', () => {
    const reloaded = async (...texts: string[]) => {
      const e = open('one\ntwo\nthree');
      vi.spyOn(e.view, 'scrollSnapshot').mockReturnValue(EditorView.scrollIntoView(0));
      await e.find('three');
      texts.forEach((text, i) => e.load(text, id(1, i + 2)));
      scrolls.length = 0;
      return e;
    };

    it.each([
      ['', ['one, and more\ntwo\nthree']],
      [' twice, the second before the first was searched', ['one!\ntwo\nthree', 'one, and more\ntwo\nthree']],
    ])('stays at that match%s', async (_, texts) => {
      const e = await reloaded(...texts);
      await settle();
      expect(e.at()).toBe('1 of 1');
      e.finder.close();
      expect([scrolls, e.selection()]).toEqual([[18], [18, 23]]);
    });

    it('goes back if the match is no longer in that line', async () => {
      const e = await reloaded('one, three\ntwo\nfour!');
      await settle();
      expect(e.at()).toBe('- of 1');
      e.finder.close();
      expect(scrolls).toEqual([0]);
    });

    it('goes back at once if the line is gone', async () => {
      const e = await reloaded('one, and more');
      e.finder.close();
      expect(scrolls).toEqual([0]);
    });
  });

  it('starts afresh the next time', async () => {
    const e = open('one two');
    await e.find('zzz');
    e.finder.search({ matchCase: true });
    e.finder.close();
    e.finder.open();
    expect(e.finder.getView()?.inputs).toEqual({ query: '', matchCase: false, wholeWord: false });
  });
});

describe('what others do to the text', () => {
  it('a selection by the user or a jump is where the search goes on, and stays', async () => {
    const e = open('one one one one');
    await e.find('one');
    e.view.dispatch({ selection: { anchor: 5 } });
    expect(e.at()).toBe('- of 4');
    e.finder.move('next');
    expect(e.at()).toBe('3 of 4');
    e.view.dispatch({ selection: { anchor: 5 } });
    scrolls.length = 0;
    e.finder.close();
    expect(e.selection()).toEqual([5, 5]);
    expect(scrolls).toEqual([]);
  });

  it('a jump while the search is running is not undone by its result', async () => {
    const e = open('one two one');
    e.finder.open();
    e.finder.search({ query: 'one' });
    e.view.dispatch({ selection: { anchor: 6 } });
    await settle();
    expect(e.at()).toBe('- of 2');
    expect(scrolls).toEqual([]);
    expect(e.selection()).toEqual([6, 6]);
  });

  it('typing updates the matches and leaves the user in peace', async () => {
    const e = open('one two');
    await e.find('one');
    scrolls.length = 0;
    e.type(0, 'two one ');
    // Until the new count is there, the marks move with the text but nothing is counted.
    expect(e.at()).toBe('searching');
    expect(e.marks()).toEqual(['one']);
    await settle();
    expect(e.at()).toBe('- of 2');
    e.finder.close();
    expect(e.selection()).toEqual([8, 8]);
    expect(scrolls).toEqual([]);
  });

  it('any other edit keeps the current match, unless it is gone', async () => {
    const e = open('one one one');
    await e.find('one');
    e.finder.move('next');
    scrolls.length = 0;
    e.view.dispatch({ changes: { from: 0, to: 4 } });
    await settle();
    expect(e.at()).toBe('1 of 2');
    undo(e.view);
    await settle();
    expect(e.at()).toBe('2 of 3');
    e.view.dispatch({ changes: { from: 5, to: 6, insert: 'x' } });
    await settle();
    expect(e.at()).toBe('- of 2');
    expect(scrolls.filter((at) => at !== e.selection()[1])).toEqual([]);
    e.finder.move('next');
    expect(e.at()).toBe('2 of 2');
  });

  it('a step right after an edit is one in the new text', async () => {
    const e = open('one one one');
    await e.find('one');
    e.finder.move('next');
    e.view.dispatch({ changes: { from: 0, insert: '- ' } });
    e.finder.move('previous');
    expect(e.at()).toBe('searching');
    await settle();
    expect(e.at()).toBe('1 of 3');
  });

  it('a reload from outside is searched again, without moving', async () => {
    const e = open('one one one');
    await e.find('one');
    e.finder.move('next');
    scrolls.length = 0;
    e.load('one one one zero one', id(1, 2));
    expect(e.at()).toBe('searching');
    await settle();
    expect(e.at()).toBe('2 of 4');
    expect(e.finder.getView()?.inputs.query).toBe('one');
    expect(e.selection()).toEqual([0, 0]);
    expect(scrolls).toEqual([]);
    e.finder.move('next');
    expect(e.at()).toBe('3 of 4');
  });

  it('a step moves on, however often the file is reloaded', async () => {
    const e = open('one one one');
    await e.find('one');
    const seen = [];
    for (let generation = 2; generation < 6; generation += 1) {
      e.load(`one one one${'.'.repeat(generation)}`, id(1, generation));
      await settle();
      e.finder.move('next');
      seen.push(e.at());
    }
    expect(seen).toEqual(['2 of 3', '3 of 3', '1 of 3', '2 of 3']);
  });

  it('after a reload, a match that is gone is not the current one, and the next one is next', async () => {
    const e = open('one one one');
    await e.find('one');
    e.finder.move('next');
    e.load('one two one', id(1, 2));
    await settle();
    expect(e.at()).toBe('- of 2');
    e.finder.move('next');
    expect(e.at()).toBe('2 of 2');
  });

  it('goes on from the same line after a reload, also without a match there', async () => {
    const e = open('one\none\n\ntwo\none', [9, 9]);
    await e.find('zzz');
    e.load('one one one\none\n\ntwo\none', id(1, 2));
    await e.find('one');
    expect(e.at()).toBe('5 of 5');
  });

  it('closing and resizing before a reloaded file is searched do not use the old place', async () => {
    // The new text has a match at that place, so nothing but the search may tell.
    const e = open('one two one two');
    await e.find('two');
    e.finder.move('next');
    e.load('two one two one two', id(1, 2));
    scrolls.length = 0;
    window.dispatchEvent(new Event('resize'));
    expect(e.at()).toBe('searching');
    e.finder.close();
    expect(e.selection()).toEqual([0, 0]);
    expect(scrolls).toEqual([]);
  });

  it('a match that is gone after a reload is not marked, nor selected by closing', async () => {
    const e = open('one one one');
    await e.find('one');
    e.finder.move('next');
    e.load('two two two', id(1, 2));
    scrolls.length = 0;
    window.dispatchEvent(new Event('resize'));
    await new Promise(requestAnimationFrame);
    await settle();
    expect(e.currentMark()).toBeUndefined();
    expect(scrolls).toEqual([]);
    e.finder.close();
    expect(e.selection()).toEqual([0, 0]);
    // Back to where the search began.
    expect(scrolls).toEqual([0]);
  });

  it('a reload with less text does not break an edit that comes before the search', async () => {
    const e = open(`${'x'.repeat(600)} one`);
    await e.find('one');
    e.load('two', id(1, 2));
    e.view.dispatch({ changes: { from: 0, insert: '// ' } });
    expect(e.view.state.doc.toString()).toBe('// two');
  });

  it('once a reloaded file is searched, the old place no longer counts', async () => {
    const e = open('one one one');
    await e.find('one');
    e.load('one one one', id(1, 2));
    await settle();
    e.finder.move('next');
    e.view.dispatch({ changes: { from: 4, to: 8 } });
    await settle();
    expect(e.at()).toBe('- of 2');
  });

  it('without its match, the search goes on from where that was, not from where it started', async () => {
    const e = open('one xxx two two', [8, 8]);
    await e.find('one');
    e.view.dispatch({
      changes: [
        { from: 0, to: 3, insert: 'two' },
        { from: 4, to: 7, insert: 'one' },
        { from: 12, to: 15, insert: 'one' },
      ],
    });
    await settle();
    e.finder.move('next');
    expect(e.at()).toBe('1 of 2');
  });

  it('nor after a reload', async () => {
    const e = open('two one two two');
    await e.find('one');
    e.load('two xxx two two', id(1, 2));
    e.finder.search({ query: 'two' });
    await settle();
    expect(e.at()).toBe('2 of 3');
  });

  it('another search before a reloaded file is searched starts at the old place, not after it', async () => {
    const e = open('one one one one');
    await e.find('one');
    e.finder.move('next');
    e.load('one one one one', id(1, 2));
    e.finder.search({ matchCase: true });
    e.finder.move('next');
    await settle();
    expect(e.at()).toBe('2 of 4');
  });

  it('an edit or a second reload before the search moves the old place along', async () => {
    const e = open('one one one');
    await e.find('one');
    e.finder.move('next');
    e.load('one one one', id(1, 2));
    e.view.dispatch({ changes: { from: 0, insert: '- ' } });
    e.load('- one one one', id(1, 3));
    await settle();
    expect(e.at()).toBe('2 of 3');
  });

  it('after a reload, the search goes on from the match, not from where it started', async () => {
    const e = open('xxx two one');
    await e.find('one');
    e.load('one two one', id(1, 2));
    await settle();
    expect(e.at()).toBe('2 of 2');
  });

  it('a reload with less text does not break the next edit', async () => {
    const e = open(`${'x'.repeat(600)} one`);
    await e.find('one');
    e.load('one\ntwo', id(1, 2));
    await settle();
    e.view.dispatch({ changes: { from: 0, insert: '// ' } });
    expect(e.view.state.doc.toString()).toBe('// one\ntwo');
    await settle();
    e.finder.move('next');
    expect(e.at()).toBe('1 of 1');
  });

  it('a step waits for the search of a reloaded file', async () => {
    const e = open('one one one');
    await e.find('one');
    e.finder.move('next');
    e.load('one one one', id(1, 2));
    e.finder.move('next');
    e.finder.move('next');
    await settle();
    expect(e.at()).toBe('3 of 3');
  });

  it('a selection made while a reloaded file is searched is where the search goes on', async () => {
    const e = open('one one one one');
    await e.find('one');
    e.load('one one one one', id(1, 2));
    e.view.dispatch({ selection: { anchor: 12 } });
    await settle();
    expect(e.at()).toBe('- of 4');
    expect(e.selection()).toEqual([12, 12]);
    e.finder.move('next');
    expect(e.at()).toBe('4 of 4');
  });

  it('a new query is still shown when the file is reloaded before it is found', async () => {
    const e = open('one two one');
    await e.find('one');
    e.finder.search({ query: 'two' });
    e.load('two one two', id(1, 2));
    await settle();
    expect(e.at()).toBe('1 of 2');
  });

  it('nothing stays marked in a text that was gone for a moment', async () => {
    const e = open('one one');
    await e.find('one');
    e.commands.setAccess('unavailable');
    expect(e.marks()).toEqual([]);
    e.commands.setAccess('edit');
    await settle();
    expect(e.at()).toBe('closed');
    expect(e.marks()).toEqual([]);
    expect(e.finder.close()).toBe(false);
  });

  it.each([
    ['another file', (e: Editor) => e.load('one', id(2))],
    ['a file that is loading or covered', (e: Editor) => e.commands.setAccess('unavailable')],
  ])('%s closes it for good', async (_, change) => {
    const e = open('one one');
    await e.find('one');
    e.finder.search({ query: 'on' });
    change(e);
    expect(e.at()).toBe('closed');
    e.load('one one', id(3));
    await settle();
    expect(e.at()).toBe('closed');
    expect(e.marks()).toEqual([]);
    e.finder.open();
    expect(e.finder.getView()?.inputs.query).toBe('');
  });

  it.each(['read-only', 'conflict'] as const)('it goes on while the file is %s', async (access) => {
    const e = open('one one');
    await e.find('one');
    e.commands.setAccess(access);
    await settle();
    expect(e.at()).toBe('1 of 2');
    e.finder.move('next');
    expect(e.at()).toBe('2 of 2');
  });

  it('it waits for an input method in the text, and a step ends that', async () => {
    const e = open('one two');
    await e.find('one');
    composing(e, true);
    e.type(7, ' one');
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(e.at()).toBe('searching');
    composing(e, false);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(e.at()).toBe('- of 2');

    composing(e, true);
    e.type(0, 'one ');
    vi.spyOn(e.view.contentDOM, 'blur').mockImplementation(() => void composing(e, false));
    e.finder.move('next');
    await settle();
    expect(e.at()).toBe('2 of 3');
  });
});

describe('the pieces around it', () => {
  it('the keys in the text work only while someone answers them', async () => {
    const e = open('one');
    expect(e.commands.searchKeys?.close()).toBe(false);
    expect(e.commands.searchKeys?.open()).toBe(true);
    expect(e.commands.searchKeys?.close()).toBe(true);
    e.commands.setAccess('unavailable');
    expect(e.commands.searchKeys?.open()).toBe(false);
    disconnect();
    expect(e.commands.searchKeys).toBeNull();
  });

  it('closing ends an open word first', async () => {
    const e = open('one two');
    await e.find('two');
    composing(e, true);
    const blur = vi.spyOn(e.view.contentDOM, 'blur').mockImplementation(() => void composing(e, false));
    e.finder.close();
    expect(blur).toHaveBeenCalledOnce();
    expect(e.selection()).toEqual([4, 7]);
  });

  it('without its toolbar, Find is closed and leaves no marks', async () => {
    const e = open('one two');
    await e.find('two');
    disconnect();
    expect(e.at()).toBe('closed');
    expect(e.marks()).toEqual([]);
  });

  describe('when the pane gets another size', () => {
    /** A pane of 50 to 150 px, with the match at `top`. */
    async function find(top = 60) {
      const e = open('one two');
      const pane = { height: 100, top };
      const layout = () => new Promise(requestAnimationFrame);
      vi.spyOn(e.view.scrollDOM, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 50, 300, pane.height));
      vi.spyOn(e.view, 'coordsAtPos').mockImplementation(() =>
        Number.isNaN(pane.top) ? null : { top: pane.top, bottom: pane.top + 18, left: 0, right: 0 },
      );
      await e.find('two');
      await layout();
      scrolls.length = 0;
      return {
        ...e,
        layout,
        scroll: (to: number) => {
          pane.top = to;
          e.view.scrollDOM.dispatchEvent(new Event('scroll'));
        },
        resize: async (height = pane.height) => {
          pane.height = height;
          window.dispatchEvent(new Event('resize'));
          await layout();
        },
        settled: () => new Promise((resolve) => setTimeout(resolve, 120)),
      };
    }

    it('the current match is shown, and again when the text has settled', async () => {
      const e = await find();
      await e.resize();
      expect(scrolls).toEqual([4]);
      await e.settled();
      expect(scrolls).toEqual([4, 4]);
    });

    it.each([20, 160, NaN])('it is not if the user has scrolled away from it (to %d)', async (off) => {
      const e = await find();
      e.scroll(off);
      await e.resize();
      expect(scrolls).toEqual([]);
      e.scroll(60);
      await e.resize();
      expect(scrolls).toEqual([4]);
    });

    it('once it has settled, a scroll is the user’s again', async () => {
      const e = await find();
      await e.resize();
      await e.settled();
      scrolls.length = 0;
      e.scroll(500);
      await e.resize();
      await e.settled();
      expect(scrolls).toEqual([]);
    });

    it('a scroll by the new line breaks is not the user’s', async () => {
      const e = await find();
      await e.resize();
      e.scroll(500);
      await e.resize();
      expect(scrolls).toEqual([4, 4]);
      await e.settled();
      expect(scrolls).toEqual([4, 4, 4]);
    });

    it('a match that came back on screen with a larger pane stays there in a smaller one', async () => {
      const e = await find();
      e.scroll(200);
      await e.resize(300);
      expect(scrolls).toEqual([]);
      await e.resize(100);
      expect(scrolls).toEqual([4]);
    });

    it('an edit elsewhere is no reason to go back to it', async () => {
      const e = await find();
      e.scroll(500);
      e.view.dispatch({ changes: { from: 0, to: 3, insert: 'six' } });
      await settle();
      expect(e.at()).toBe('1 of 1');
      await e.layout();
      await e.resize();
      expect(scrolls).toEqual([]);
    });

    it.each([
      [60, [4]],
      [500, []],
    ])('after a reload it is shown if it was on screen (at %i)', async (top, expected) => {
      const e = await find();
      e.scroll(top);
      e.load('one two', id(1, 2));
      await settle();
      await e.layout();
      await e.resize();
      expect(scrolls).toEqual(expected);
    });

    it('a step is, also right after a resize', async () => {
      const e = await find();
      e.scroll(20);
      window.dispatchEvent(new Event('resize'));
      e.finder.move('next');
      await e.layout();
      await e.resize();
      expect(scrolls).toEqual([4, 4]);
    });

    it('there is nothing to show without a current match, or without a view', async () => {
      const e = await find();
      e.view.dispatch({ selection: EditorSelection.cursor(0) });
      await e.resize();
      expect(scrolls).toEqual([]);
      e.finder.move('next');
      await e.resize();
      e.view.destroy();
      const dispatched = vi.spyOn(e.view, 'dispatch');
      window.dispatchEvent(new Event('resize'));
      await e.settled();
      expect(dispatched).not.toHaveBeenCalled();
    });
  });

  it.each([
    [600, 40],
    [98, 40],
    [58, 20],
    [10, 0],
  ])('in a pane of %i pixels, a match gets a margin of %i', async (height, margin) => {
    const e = open('one two');
    vi.spyOn(e.view.scrollDOM, 'clientHeight', 'get').mockReturnValue(height);
    vi.spyOn(e.view, 'defaultLineHeight', 'get').mockReturnValue(18);
    await e.find('two');
    expect(margins).toEqual([margin]);
  });

  it('says so if the browser cannot search the text', async () => {
    const { Segmenter } = Intl;
    Object.assign(Intl, { Segmenter: undefined });
    try {
      const e = open('é');
      await e.find('é');
      expect(e.at()).toBe('unavailable');
    } finally {
      Object.assign(Intl, { Segmenter });
    }
  });
});

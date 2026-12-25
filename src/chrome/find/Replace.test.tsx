// IR-232 — Replace in the whole app: its row, its confirmation, and what happens to the file.
// What only a browser does (layout, scrolling, the focus that a dialog gives back, real input
// methods) was checked in Chromium; see the pull request.
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@immediately-run/sdk/sandboxUtils', async () => (await import('../../test/fakeHost')).sandboxUtils);
vi.mock('@immediately-run/sdk/ready', async () => (await import('../../test/fakeHost')).ready);
vi.mock('@immediately-run/sdk', async () => (await import('../../test/fakeHost')).sdk);
vi.mock('../../fs/mountFs', async () => (await import('../../test/fakeHost')).mountFs);

import { host, mountAs, resetHost } from '../../test/fakeHost';
import { bar, button, changeOutside, count, field, key, open, press, said, type, wait, type Editor } from '../../test/findApp';

const LOCALE = '{"Save":"Save","hint":"Save {name}"}';

const inMenu = (menu: string, entry: RegExp) =>
  within(screen.getByRole('dialog', { name: menu })).getByRole('button', { name: entry });
const pick = async (menu: string, entry: RegExp) => {
  press(menu);
  fireEvent.click(inMenu(menu, entry));
  await wait();
};
const question = () => screen.queryByRole('dialog', { name: /^(Replace|Delete) / });
const answer = (name: string | RegExp) => within(question()!).getByRole('button', { name });
const ctrlH = (target: Element) => key(target, 'h', { ctrlKey: true });
const enter = async (more: object = {}) => {
  key(field('With'), 'Enter', more);
  await wait();
};
const result = () => document.querySelector('.ed-replaced > span')?.textContent;
const typeInText = async (e: Editor, insert: string) => {
  act(() => e.view.dispatch({ changes: { from: e.view.state.doc.length, insert }, userEvent: 'input.type' }));
  await wait();
};

/** Opens Find and replace for `query`. */
async function replacing(query: string, replacement: string): Promise<Editor> {
  const e = await open();
  await pick('More', /Find and replace/);
  await type(query);
  await type(replacement, 'With');
  return e;
}

beforeEach(() => {
  vi.useFakeTimers();
  resetHost({ '/a.md': 'a a', '/b.md': 'a' });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a translation file', () => {
  beforeEach(() => resetHost({ '/locales/fr.json': LOCALE }));

  it('only the value changes, and the key and the placeholder stay', async () => {
    const e = await replacing('Save', 'Enregistrer');
    expect(count()).toBe('1 of 3');
    press('Next match');
    press('Replace');
    await wait();
    expect(e.text()).toBe('{"Save":"Enregistrer","hint":"Save {name}"}');
    expect(count()).toBe('2 of 2');
    expect(result()).toBe('Replaced 1 match.');
    await wait(5000);
    expect(host.files.get('/wt/locales/fr.json')).toBe(e.text());
    press('Undo');
    await wait();
    expect(e.text()).toBe(LOCALE);
    // Back at the match, not at the next one.
    expect(count()).toBe('2 of 3');
  });

  it('replacing all of it asks first, and says that keys are among the matches', async () => {
    const e = await replacing('Save', 'Enregistrer');
    press('Next match');
    press('Replace all…');
    const dialog = question()!;
    expect(dialog).toHaveAccessibleName('Replace 3 matches in fr.json?');
    expect(dialog).toHaveTextContent('Includes keys and placeholders');
    const [query, replacement, before, after] = [...dialog.querySelectorAll('dd')].map((dd) => dd.textContent);
    expect([query, replacement]).toEqual(['Save', 'Enregistrer']);
    // Around the match that the user is at.
    expect(before).toBe(LOCALE);
    expect(after).toBe('{"Save":"Enregistrer","hint":"Save {name}"}');
    expect(answer('Cancel')).toHaveFocus();
    fireEvent.click(answer('Cancel'));
    await wait();
    expect(question()).toBeNull();
    expect(e.text()).toBe(LOCALE);
    expect(count()).toBe('2 of 3');
  });

  it('a bulk change is one write and one step to undo', async () => {
    const e = await replacing('Save', 'Enregistrer');
    await typeInText(e, '\n');
    await wait(5000);
    host.calls = [];
    press('Replace all…');
    fireEvent.click(answer('Replace 3 matches'));
    await wait();
    expect(e.text()).toBe('{"Enregistrer":"Enregistrer","hint":"Enregistrer {name}"}\n');
    expect(question()).toBeNull();
    expect(result()).toBe('Replaced 3 matches.');
    expect(said()).toBe('Replaced 3 matches.');
    await wait(5000);
    expect(host.calls.filter((call) => call.startsWith('write'))).toHaveLength(1);
    press('Undo');
    expect(e.text()).toBe(`${LOCALE}\n`);
    expect(said()).toBe('Undone');
  });
});

describe('opening it', () => {
  it('with the menu goes to the query first', async () => {
    await open();
    await pick('More', /Find and replace/);
    expect(field()).toHaveFocus();
    expect(field('With')).toBeInTheDocument();
    expect(bar()).toHaveAttribute('data-side', 'find');
  });

  it('with the key goes to the query, and then to the replacement', async () => {
    const e = await open();
    // Anywhere else, the key is the browser's.
    expect(ctrlH(button('Undo'))).toBe(true);
    expect(bar()).toBeNull();
    act(() => e.view.dispatch({ selection: { anchor: 0, head: 1 } }));
    expect(ctrlH(e.view.contentDOM)).toBe(false);
    await wait();
    expect(field()).toHaveFocus();
    expect(field()).toHaveValue('a');
    expect(ctrlH(field())).toBe(false);
    expect(field('With')).toHaveFocus();
    // Ctrl+F goes back, and the row stays.
    expect(key(field('With'), 'f', { ctrlKey: true })).toBe(false);
    expect(field()).toHaveFocus();
    expect(field('With')).toBeInTheDocument();
  });

  it('from Options goes to the replacement, and hiding it keeps the text', async () => {
    await open();
    press('Find');
    await type('a');
    expect(screen.queryByRole('textbox', { name: 'With' })).toBeNull();
    await pick('Options', /Show replacement/);
    expect(field('With')).toHaveFocus();
    await type('b', 'With');
    await pick('Options', /Hide replacement/);
    expect(screen.queryByRole('textbox', { name: 'With' })).toBeNull();
    await pick('Options', /Show replacement/);
    expect(field('With')).toHaveValue('b');
  });

  it('starts empty after Find was closed', async () => {
    await replacing('a', 'b');
    key(field('With'), 'Escape');
    await wait();
    expect(bar()).toBeNull();
    press('Find');
    expect(screen.queryByRole('textbox', { name: 'With' })).toBeNull();
    await pick('Options', /Show replacement/);
    expect(field('With')).toHaveValue('');
  });

  it('a pane with room for one field can switch between them', async () => {
    await replacing('a', 'b');
    expect(bar()).toHaveAttribute('data-side', 'find');
    press('With');
    expect(bar()).toHaveAttribute('data-side', 'with');
    expect(field('With')).toHaveFocus();
    press('Find');
    expect(bar()).toHaveAttribute('data-side', 'find');
    expect(field()).toHaveFocus();
    // It follows the user, so that a phone that is turned does not hide what has the focus.
    act(() => field('With').focus());
    expect(bar()).toHaveAttribute('data-side', 'with');
    act(() => field().focus());
    expect(bar()).toHaveAttribute('data-side', 'find');
  });

  it('shows the match again, since the row takes its height from the text', async () => {
    const e = await open();
    press('Find');
    await type('a');
    press('Options');
    const scrolled = vi.spyOn(e.view, 'dispatch');
    fireEvent.click(inMenu('Options', /Show replacement/));
    expect(scrolled).toHaveBeenCalledOnce();
    expect(count()).toBe('1 of 2');
  });
});

describe('replacing one by one', () => {
  it('visits what was there, not what was inserted, and then waits', async () => {
    const e = await replacing('a', 'aa');
    act(() => field('With').focus());
    await enter();
    expect(e.text()).toBe('aa a');
    expect(count()).toBe('3 of 3');
    await enter();
    expect(e.text()).toBe('aa aa');
    expect(count()).toBe('4 matches');
    expect(result()).toBe('Replaced 1 match. No more to replace.');
    expect(said()).toBe('Replaced 1 match. No more to replace.');
    await enter();
    expect(e.text()).toBe('aa aa');
    expect(said()).toBe('Go to a match first');
    expect(field('With')).toHaveFocus();
  });

  it('one press of Enter is one match, however long it is held', async () => {
    const e = await replacing('a', 'b');
    await enter();
    for (let i = 0; i < 3; i++) await enter({ repeat: true });
    expect(e.text()).toBe('b a');
  });

  it('Enter in an input method is not one', async () => {
    const e = await replacing('a', 'b');
    await enter({ isComposing: true });
    await enter({ keyCode: 229 });
    await enter({ shiftKey: true });
    expect(e.text()).toBe('a a');
  });

  it('a button takes a word that is still open in With', async () => {
    const e = await replacing('a', '');
    fireEvent.compositionStart(field('With'));
    await type('に', 'With');
    press('Replace');
    await wait();
    expect(e.text()).toBe('に a');
  });

  it.each(['Replace', 'Replace all…'])('%s searches a word that is still open in Find first', async (name) => {
    const e = await replacing('a', 'b');
    fireEvent.compositionStart(field());
    await type('zzz');
    // The result is still that of the last query.
    press(name);
    expect(said()).toBe('Still searching');
    expect(question()).toBeNull();
    await wait();
    expect(count()).toBe('No matches');
    expect(e.text()).toBe('a a');
  });

  it('with nothing deletes, and says so', async () => {
    const e = await replacing('a', '');
    expect(screen.queryByRole('button', { name: 'Replace' })).toBeNull();
    press('Delete match');
    await wait();
    expect(e.text()).toBe(' a');
    expect(result()).toBe('Deleted 1 match.');
    press('Delete all…');
    expect(question()).toHaveAccessibleName('Delete 1 match in a.md?');
    expect(question()).toHaveTextContent('Replace withnothing');
    expect(question()).not.toHaveTextContent('Includes keys');
    fireEvent.click(answer('Delete 1 match'));
    await wait();
    expect(e.text()).toBe(' ');
  });

  it('a match that already reads like that is left alone', async () => {
    resetHost({ '/a.md': 'b B' });
    const e = await replacing('b', 'b');
    expect(button('Replace')).toHaveAttribute('aria-disabled', 'true');
    press('Replace');
    expect(said()).toBe('This match already reads like that');
    press('Replace all…');
    expect(question()).toHaveAccessibleName('Replace 1 match in a.md?');
    expect(question()).toHaveTextContent('1 match more already reads like that.');
    fireEvent.click(answer('Replace 1 match'));
    await wait();
    expect(e.text()).toBe('b b');
    press('Replace all…');
    expect(question()).toBeNull();
    expect(said()).toBe('Every match already reads like that');
  });

  it('starts again from the top, and says so', async () => {
    await replacing('a', 'b');
    press('Next match');
    await enter();
    expect(count()).toBe('1 of 1');
    await wait(1000);
    expect(said()).toBe('Back at the top: 1 of 1');
  });

  it('ends a word that is open in the text, which would refuse the change', async () => {
    const e = await replacing('a', 'b');
    let composing = true;
    vi.spyOn(e.view, 'composing', 'get').mockImplementation(() => composing);
    e.view.contentDOM.addEventListener('blur', () => (composing = false), { once: true });
    act(() => e.view.focus());
    press('Replace');
    await wait();
    expect(e.text()).toBe('b a');
  });

  describe('before the changed text has been searched', () => {
    beforeEach(() => resetHost({ '/a.md': 'a a a a' }));

    it('Next goes past what was inserted', async () => {
      const e = await replacing('a', 'aa');
      key(field('With'), 'Enter');
      press('Next match');
      await wait();
      expect(e.text()).toBe('aa a a a');
      expect(count()).toBe('3 of 5');
    });

    it('the user can go elsewhere', async () => {
      const e = await replacing('a', 'x');
      key(field('With'), 'Enter');
      act(() => e.view.dispatch({ selection: { anchor: 5 } }));
      press('Next match');
      await wait();
      expect(e.text()).toBe('x a a a');
      expect(count()).toBe('3 of 3');
    });

    it('another query is a new search, not the end of this one', async () => {
      await replacing('a', 'x');
      key(field('With'), 'Enter');
      await type('x');
      expect(count()).toBe('1 of 1');
      expect(result()).toBe('Replaced 1 match.');
    });
  });
});

describe('the Undo next to the result', () => {
  it.each<[string, (e: Editor) => Promise<void>]>([
    ['typing', (e) => typeInText(e, '!')],
    ['another Undo', () => pick('Options', /^Undo/)],
    ['a change from outside', async () => (changeOutside('/a.md', 'a b'), await wait(5000))],
    ['Dismiss', async () => press('Dismiss')],
  ])('is gone after %s', async (_, change) => {
    const e = await replacing('a', 'b');
    await enter();
    expect(button('Undo')).toBeInTheDocument();
    await change(e);
    await wait();
    expect(result()).toBeUndefined();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('dismissing it leaves the change and its place in the history', async () => {
    const e = await replacing('a', 'b');
    await enter();
    act(() => button('Dismiss').focus());
    press('Dismiss');
    // It would be lost with the button.
    expect(field('With')).toHaveFocus();
    await pick('Options', /^Undo/);
    expect(e.text()).toBe('a a');
  });

  it('is what Undo in Options does as well', async () => {
    resetHost({ '/a.md': 'a a a' });
    await replacing('a', 'b');
    press('Next match');
    await enter();
    expect(count()).toBe('2 of 2');
    await pick('Options', /^Undo/);
    await wait();
    expect(count()).toBe('2 of 3');
    expect(said()).toBe('Undone');
  });
});

describe('the confirmation', () => {
  const asked = async () => {
    const e = await replacing('a', 'b');
    press('Replace all…');
    return e;
  };
  const isOff = () => {
    expect(answer('Replace 2 matches')).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(answer('Replace 2 matches'));
  };

  it('is off for good after a change from outside, also one with as many matches', async () => {
    const e = await asked();
    changeOutside('/a.md', 'a, a');
    await wait(5000);
    expect(within(question()!).getByRole('alert')).toHaveTextContent('The text changed in the meantime');
    isOff();
    changeOutside('/a.md', 'a a');
    await wait(5000);
    isOff();
    expect(e.text()).toBe('a a');
    fireEvent.click(answer('Cancel'));
    await wait();
    press('Replace all…');
    fireEvent.click(answer('Replace 2 matches'));
    expect(e.text()).toBe('b b');
  });

  it('is off once the file also changed elsewhere, and Find still works', async () => {
    const e = await replacing('a', 'b');
    host.writeError = new Error('disk full');
    await typeInText(e, ' a');
    press('Replace all…');
    changeOutside('/a.md', 'theirs');
    await wait(5000);
    expect(screen.getByText(/choose a version first/)).toBeInTheDocument();
    fireEvent.click(answer('Replace 3 matches'));
    expect(e.text()).toBe('a a a');
    fireEvent.click(answer('Cancel'));
    await wait();
    expect(button('Replace')).toHaveAttribute('title', 'Can’t replace until you choose a version of this file');
    press('Next match');
    expect(count()).toMatch(/of 3/);
  });

  it('is off once the file is read-only, also when it no longer is', async () => {
    const e = await asked();
    mountAs('ro');
    e.rerender();
    await wait();
    expect(within(question()!).getByRole('alert')).toHaveTextContent('This file is read-only now');
    isOff();
    mountAs('rw');
    e.rerender();
    await wait();
    isOff();
    expect(e.text()).toBe('a a');
  });

  it('closes with its file, and does not come back with it', async () => {
    const e = await asked();
    host.activeFile = '/b.md';
    e.rerender();
    await wait();
    expect(question()).toBeNull();
    expect(said()).toBe('Nothing was replaced');
    host.activeFile = '/a.md';
    e.rerender();
    await wait();
    expect(question()).toBeNull();
    expect(bar()).toBeNull();
    expect(e.text()).toBe('a a');
  });

  it('is not answered by the second click or a held Enter of what opened it', async () => {
    const e = await asked();
    fireEvent.click(answer('Replace 2 matches'), { detail: 2 });
    expect(e.text()).toBe('a a');
    expect(fireEvent.keyDown(answer('Cancel'), { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(answer('Cancel'), { key: 'Enter' })).toBe(true);
  });

  it('gives the focus back to its button, which Safari does not focus on a click', async () => {
    await replacing('a', 'b');
    const { showModal } = HTMLDialogElement.prototype;
    let before: Element | null = null;
    vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (this: HTMLDialogElement) {
      before = document.activeElement;
      showModal.call(this);
    });
    press('Replace all…');
    expect(before).toBe(button('Replace all…'));
  });
});

describe('around it', () => {
  it('a failed save is told apart from the replacement, which stands', async () => {
    const e = await replacing('a', 'b');
    host.writeError = new Error('disk full');
    await enter();
    await wait(5000);
    expect(screen.getByRole('alert')).toHaveTextContent('Save failed: disk full');
    expect(result()).toBe('Replaced 1 match.');
    expect(e.text()).toBe('b a');
    press('Undo');
    expect(e.text()).toBe('a a');
  });

  it('a read-only file can be searched, and says why nothing can be replaced', async () => {
    mountAs('ro');
    const e = await open();
    press('More');
    expect(inMenu('More', /Find and replace/)).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(inMenu('More', /Find and replace/));
    expect(bar()).toBeNull();
    expect(said()).toBe('Can’t replace: this file is read-only');
    ctrlH(e.view.contentDOM);
    await wait();
    expect(field()).toHaveFocus();
    expect(screen.queryByRole('textbox', { name: 'With' })).toBeNull();
    await pick('Options', /Show replacement/);
    expect(screen.queryByRole('textbox', { name: 'With' })).toBeNull();
    await type('a');
    expect(count()).toBe('1 of 2');
  });

  it('neither text goes anywhere but into the file', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) => vi.spyOn(console, name));
    const fetched = vi.spyOn(globalThis, 'fetch');
    await replacing('a', 'secret');
    const before = [...host.calls];
    press('Replace all…');
    fireEvent.click(answer('Cancel'));
    await wait(5000);
    expect(host.calls).toEqual(before);
    for (const log of [...logs, fetched]) expect(log).not.toHaveBeenCalled();
    expect(location.href).not.toContain('secret');
  });
});

// IR-277 — the button that stands for a notice in a low pane, and its sheet, in the whole app.
// jsdom applies no stylesheet: here the notice above the toolbar and the button are both there.
// That a low pane shows only the button, and what fits, was checked in Chromium; see the pull
// request.
import { act, fireEvent, screen, within } from '@testing-library/react';
import { undoDepth } from '@codemirror/commands';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@immediately-run/sdk/sandboxUtils', async () => (await import('../../test/fakeHost')).sandboxUtils);
vi.mock('@immediately-run/sdk/ready', async () => (await import('../../test/fakeHost')).ready);
vi.mock('@immediately-run/sdk', async () => (await import('../../test/fakeHost')).sdk);
vi.mock('../../fs/mountFs', async () => (await import('../../test/fakeHost')).mountFs);

import { host, mountAs, resetHost } from '../../test/fakeHost';
import { bar, button, changeOutside, field, open, press, type, wait } from '../../test/findApp';

const CHANGED = 'Changed on disk';
const sheet = () => screen.queryByRole('alertdialog', { name: /changed on disk/ });
const inSheet = (name: string) => within(sheet()!).getByRole('button', { name });
const writes = () => host.calls.filter((call) => call.startsWith('write'));

/** `/a.md` with "mine" in the editor and "theirs" on disk. */
async function conflict() {
  const e = await open();
  act(() => e.view.dispatch({ changes: { from: 0, to: 6, insert: 'mine' }, userEvent: 'input.type' }));
  changeOutside('/a.md', 'theirs');
  await wait(1000);
  return e;
}
async function openSheet() {
  const e = await conflict();
  press(CHANGED);
  await wait(300);
  return e;
}

beforeEach(() => {
  vi.useFakeTimers();
  resetHost({ '/a.md': 'before', '/b.md': 'other' });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a conflict', () => {
  it('is said once, whatever is opened and closed after it', async () => {
    await conflict();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('a.md changed on disk while you were editing. Saving is blocked until you choose.');
    const changes = vi.fn();
    const watch = new MutationObserver(changes);
    watch.observe(alert, { childList: true, characterData: true, subtree: true });
    press('Find');
    press(CHANGED);
    press('Close');
    await wait();
    press('Done');
    await wait();
    expect(screen.getByRole('alert')).toBe(alert);
    expect(changes).not.toHaveBeenCalled();
    watch.disconnect();
  });

  it('has one button, in the toolbar or in the Find bar', async () => {
    await conflict();
    expect(button(CHANGED).closest('.ed-tools')).not.toBeNull();
    press('Find');
    expect(bar()).toContainElement(button(CHANGED));
  });

  it('is still there when the sheet is closed, and nothing is saved', async () => {
    const e = await openSheet();
    expect(inSheet('Close')).toHaveFocus();
    fireEvent.click(inSheet('Close'));
    await wait(1000);
    expect(sheet()).toBeNull();
    expect(button(CHANGED)).toBeInTheDocument();
    expect(e.text()).toBe('mine');
    expect(e.view.state.readOnly).toBe(true);
    expect(writes()).toEqual([]);
    expect(host.files.get('/wt/a.md')).toBe('theirs');
  });

  it('“Keep mine” in the sheet saves my text and keeps my history', async () => {
    const e = await openSheet();
    fireEvent.click(inSheet('Keep mine'));
    await wait(1000);
    expect(sheet()).toBeNull();
    expect(screen.queryByRole('button', { name: CHANGED })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(host.files.get('/wt/a.md')).toBe('mine');
    expect(undoDepth(e.view.state)).toBe(1);
  });

  it('“Take theirs” in the sheet shows their text and writes nothing', async () => {
    const e = await openSheet();
    fireEvent.click(inSheet('Take theirs'));
    await wait(1000);
    expect(sheet()).toBeNull();
    expect(screen.queryByRole('button', { name: CHANGED })).toBeNull();
    expect(e.text()).toBe('theirs');
    expect(writes()).toEqual([]);
  });

  it('“Show diff” in the sheet shows both texts, theirs as it is by then', async () => {
    await openSheet();
    fireEvent.click(inSheet('Show diff'));
    const texts = () => [...sheet()!.querySelectorAll('pre')].map((pre) => pre.textContent);
    expect(texts()).toEqual(['mine', 'theirs']);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
    changeOutside('/a.md', 'theirs again');
    await wait();
    expect(texts()).toEqual(['mine', 'theirs again']);
    // The reader stays where they are.
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
    fireEvent.click(inSheet('Hide diff'));
    expect(texts()).toEqual([]);
  });

  it.each(['Keep mine', 'Take theirs'])('a double click or a held Enter on the button does not choose “%s”', async (name) => {
    const e = await openSheet();
    fireEvent.click(inSheet(name), { detail: 2 });
    // What the browser does with a key that nobody prevents is a click.
    expect(fireEvent.keyDown(inSheet(name), { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(inSheet(name), { key: 'Enter' })).toBe(true);
    await wait(1000);
    expect(sheet()).toBeInTheDocument();
    expect(e.text()).toBe('mine');
    expect(writes()).toEqual([]);
  });

  it('a second tap soon after the first chooses nothing, also where taps are not counted', async () => {
    const e = await conflict();
    press(CHANGED);
    await wait(299);
    fireEvent.click(inSheet('Take theirs'), { detail: 1 });
    await wait(1000);
    expect(sheet()).toBeInTheDocument();
    expect(e.text()).toBe('mine');
    fireEvent.click(inSheet('Take theirs'), { detail: 1 });
    await wait();
    expect(e.text()).toBe('theirs');
  });

  it('the button leaves the focus where it is when it is pressed', async () => {
    await conflict();
    expect(fireEvent.mouseDown(button(CHANGED))).toBe(false);
  });

  it('a choice made with the keyboard ends in the text, because the button is gone', async () => {
    const e = await conflict();
    act(() => button(CHANGED).focus());
    press(CHANGED);
    await wait(300);
    fireEvent.click(inSheet('Keep mine'));
    await wait();
    expect(e.view.contentDOM).toHaveFocus();
  });

  it.each([
    ['goes to the text, if the button had it and is hidden by now', true, false],
    ['is left to the browser, if the button is on show', true, true],
    ['is left to the browser, if something else had it: a phone would open its keyboard', false, false],
  ])('the focus after closing the sheet %s', async (_, byKeyboard, onShow) => {
    const e = await conflict();
    const boxes = (onShow ? [{}] : []) as unknown as DOMRectList;
    vi.spyOn(button(CHANGED), 'getClientRects').mockReturnValue(boxes);
    if (byKeyboard) act(() => button(CHANGED).focus());
    press(CHANGED);
    fireEvent.click(inSheet('Close'));
    await wait();
    expect(sheet()).toBeNull();
    if (byKeyboard && !onShow) expect(e.view.contentDOM).toHaveFocus();
    else expect(e.view.contentDOM).not.toHaveFocus();
  });

  it.each([
    ['the button', 'Find', CHANGED],
    ['Previous match', 'Find', 'Previous match'],
    ['the button', 'text', CHANGED],
  ])('hiding %s gives the focus to the %s', async (_, to, hidden) => {
    const e = await conflict();
    if (to === 'Find') press('Find');
    const boxes = vi.spyOn(button(hidden), 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    act(() => button(hidden).focus());
    act(() => button(hidden).blur());
    expect(document.body).toHaveFocus();
    act(() => button(hidden).focus());
    // The browser does this when the stylesheet hides it.
    boxes.mockReturnValue([] as unknown as DOMRectList);
    act(() => button(hidden).blur());
    expect(to === 'Find' ? field() : e.view.contentDOM).toHaveFocus();
  });

  it('a choice made from the Find field leaves the focus there', async () => {
    await conflict();
    press('Find');
    await type('mine');
    press(CHANGED);
    await wait(300);
    vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementationOnce(function (this: HTMLDialogElement) {
      this.open = false;
      field().focus();
    });
    fireEvent.click(inSheet('Take theirs'));
    await wait();
    expect(field()).toHaveFocus();
  });

  it('the sheet closes with its file and does not come back', async () => {
    const e = await openSheet();
    host.activeFile = '/b.md';
    e.rerender();
    await wait();
    expect(sheet()).toBeNull();
    expect(screen.queryByRole('button', { name: CHANGED })).toBeNull();
    host.activeFile = '/a.md';
    e.rerender();
    await wait();
    expect(sheet()).toBeNull();
  });

  it('the sheet does not turn into the one about a read-only file, and closes before it goes away', async () => {
    const e = await openSheet();
    const dialog = sheet() as HTMLDialogElement;
    mountAs('ro');
    e.rerender();
    // Somebody else writes what I have, so there is nothing left to choose.
    changeOutside('/a.md', 'mine');
    await wait();
    expect(button('Read-only')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sheet()).toBeNull();
    expect(dialog.open).toBe(false);
  });

  it('offers Previous match in Options, for a bar that is too narrow for both', async () => {
    await conflict();
    press('Find');
    await type('mine');
    press('Options');
    const options = screen.getByRole('dialog', { name: 'Options' });
    expect(within(options).getByRole('button', { name: /Previous match/ })).toBeInTheDocument();
  });
});

describe('a read-only file', () => {
  it('has the button too, whose sheet says what is possible and asks nothing', async () => {
    mountAs('ro');
    await open();
    press('Read-only');
    const about = screen.getByRole('dialog', { name: 'This file is read-only' });
    expect(about).toHaveTextContent('You can read, search and copy it, but not change it.');
    expect(within(about).getAllByRole('button').map((b) => b.textContent)).toEqual(['Close']);
    fireEvent.click(within(about).getByRole('button'));
    await wait();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('the sheet closes when another read-only file is shown', async () => {
    mountAs('ro');
    const e = await open();
    press('Read-only');
    host.activeFile = '/b.md';
    e.rerender();
    await wait();
    expect(button('Read-only')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('the sheet closes when the file can be changed, and stays closed when it cannot again', async () => {
    mountAs('ro');
    const e = await open();
    press('Read-only');
    for (const mode of ['rw', 'ro'] as const) {
      mountAs(mode);
      e.rerender();
      await wait();
      expect(screen.queryByRole('dialog')).toBeNull();
    }
    expect(button('Read-only')).toBeInTheDocument();
  });
});

it('without a notice there is no button', async () => {
  await open();
  expect(document.querySelector('.ed-notice')).toBeNull();
  press('Find');
  expect(document.querySelector('.ed-notice')).toBeNull();
});

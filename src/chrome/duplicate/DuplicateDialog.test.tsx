import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, type ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateResult, OpenResult, Refusal } from '../../core/duplicate';
import { fakeCopyHost } from '../../test/fakeCopyHost';
import { DuplicateDialog } from './DuplicateDialog';
import { ANSWER_TIMEOUT_MS } from './useDuplicate';

const source = { path: '/locales/en.json', token: 't1' };

/** Let everything that is due happen: the host's answer, and what React makes of it. */
const settle = () => act(() => vi.advanceTimersByTimeAsync(0));

/** A user who sees the result of one action before the next. */
const userOf = () => {
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  return {
    click: (element: Element) => user.click(element).then(settle),
    type: (element: Element, text: string) => user.type(element, text).then(settle),
    keyboard: (text: string) => user.keyboard(text).then(settle),
    clear: (element: Element) => user.clear(element).then(settle),
  };
};

const setup = (host = fakeCopyHost('en.json'), over: Partial<ComponentProps<typeof DuplicateDialog>> = {}) => {
  const onClose = vi.fn();
  const props = { source, siblings: ['en.json'], port: host.port, onClose, ...over };
  const view = render(<DuplicateDialog {...props} />, { wrapper: StrictMode });
  return {
    host,
    onClose,
    unmount: view.unmount,
    change: (next: typeof source) => view.rerender(<DuplicateDialog {...props} source={next} />),
    /** As a parent does that passes an inline callback. */
    renderAgain: () => view.rerender(<DuplicateDialog {...props} onClose={() => onClose()} />),
    user: userOf(),
  };
};
const field = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Name of the copy' });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const title = () => screen.getByRole('heading').textContent;
const typeName = async (user: ReturnType<typeof userOf>, name: string) => {
  await user.clear(field());
  await user.type(field(), name);
};
/** Let the time for one answer run out. */
const timeOut = () => act(() => vi.advanceTimersByTimeAsync(ANSWER_TIMEOUT_MS));

beforeEach(() => {
  // Ticking, because user-event waits for a timer of its own.
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('naming', () => {
  it('suggests a sibling with its stem selected, and says where it goes and what it holds', () => {
    setup();
    expect(field()).toHaveValue('en copy.json');
    expect(field()).toHaveFocus();
    expect([field().selectionStart, field().selectionEnd]).toEqual([0, 'en copy'.length]);
    expect(field()).toHaveAccessibleDescription(
      'In locales. Copies the current text, including unsaved edits.',
    );
    expect(screen.getByRole('dialog', { name: 'Duplicate file' })).toHaveAttribute('open');
  });

  it('names the top folder', () => {
    setup(undefined, { source: { ...source, path: '/README' } });
    expect(field()).toHaveValue('README copy');
    expect(field()).toHaveAccessibleDescription(/^In the top folder\./);
  });

  it('sends nothing on Cancel, Escape or an impossible name, which it explains at the field', async () => {
    const { host, onClose, user } = setup();
    await user.clear(field());
    await user.type(field(), '../fr.json{Enter}');
    expect(field()).toBeInvalid();
    expect(field()).toHaveAccessibleDescription(/can’t contain \//);
    expect(field()).toHaveValue('../fr.json');
    await user.click(button('Cancel'));
    expect(onClose).toHaveBeenCalledTimes(1);
    act(() => screen.getByRole<HTMLDialogElement>('dialog').close()); // what Escape does
    await settle();
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(host.created).toEqual([]);
  });

  it('sends one name, without the space a phone adds, and what the user saw', async () => {
    const { host, user } = setup();
    await typeName(user, 'fr.json {Enter}');
    expect(host.created).toEqual([{ operationId: expect.any(String), name: 'fr.json', sourceToken: 't1' }]);
  });
});

describe('a source that changes while the copy is named', () => {
  it('must be looked at again, and the name stays', async () => {
    const { host, change, user } = setup();
    await typeName(user, 'fr.json');
    change({ ...source, token: 't2' });
    expect(screen.getByText(/^The open file/)).toBeVisible();
    await user.type(field(), '{Enter}');
    await user.click(button('Create copy'));
    expect(host.created).toEqual([]);

    await user.click(button('Copy it as it is now'));
    expect(field()).toHaveFocus();
    expect(field()).toHaveValue('fr.json');
    await user.click(button('Create copy'));
    expect(host.created).toMatchObject([{ name: 'fr.json', sourceToken: 't2' }]);
  });

  it('is also what the host can say', async () => {
    const { host, user } = setup();
    host.next.refuse = { reason: 'stale' };
    await user.click(button('Create copy'));
    expect(screen.getByText(/^The open file/)).toBeVisible();
    host.next.refuse = null;
    await user.click(button('Create copy'));
    expect(host.created).toHaveLength(1);
    await user.click(button('Copy it as it is now'));
    await user.click(button('Create copy'));
    expect(host.created).toHaveLength(2);
  });
});

describe('creating', () => {
  it('starts one operation, however often it is asked, and cannot be closed before the answer', async () => {
    const host = fakeCopyHost('en.json');
    let go!: () => void;
    host.next.wait = new Promise((resolve) => (go = resolve));
    const { onClose, user } = setup(host);
    const form = field().closest('form')!;
    act(() => {
      // Two in one task, before React renders.
      form.requestSubmit();
      form.requestSubmit();
    });
    await user.type(field(), '{Enter}');
    await user.click(button('Creating copy…'));
    await user.click(button('Cancel'));
    expect(fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))).toBe(false);
    expect(host.created).toHaveLength(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(form).toHaveAttribute('aria-busy', 'true');
    expect(button('Creating copy…')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('Creating locales/en copy.json');

    go();
    await settle();
    expect(title()).toBe('Created locales/en copy.json');
    expect(host.opened).toEqual([]);
  });

  it('comes back when the browser closes the dialog in spite of that', async () => {
    const { host, onClose, user } = setup();
    let go!: () => void;
    host.next.wait = new Promise((resolve) => (go = resolve));
    await user.click(button('Create copy'));
    for (let press = 0; press < 3; press++) {
      act(() => screen.getByRole<HTMLDialogElement>('dialog').close());
      await settle();
      expect(screen.getByRole('dialog')).toHaveAttribute('open');
    }
    expect(onClose).not.toHaveBeenCalled();
    go();
    await settle();
    expect(title()).toBe('Created locales/en copy.json');
  });

  it('does not begin with the second click of a double click on what was there before', async () => {
    const { host } = setup();
    fireEvent.click(button('Create copy'), { detail: 2 });
    await settle();
    expect(host.created).toEqual([]);
    fireEvent.click(button('Create copy'), { detail: 1 });
    await settle();
    expect(host.created).toHaveLength(1);
  });

  it('keeps a name that is taken, and offers a free one', async () => {
    const { host, user } = setup(fakeCopyHost('en.json', 'fr.json'));
    await typeName(user, 'fr.json{Enter}');
    expect(field()).toHaveValue('fr.json');
    expect(field()).toBeInvalid();
    expect(field()).toHaveFocus();
    expect(field()).toHaveAccessibleDescription(/already used/);
    await user.click(button('Use “fr copy.json”'));
    await user.click(button('Create copy'));
    expect(title()).toBe('Created locales/fr copy.json');
    expect(host.files.get('fr.json')).toBe('theirs:fr.json');
    const [first, second] = host.created;
    expect(second.operationId).not.toBe(first.operationId);
  });

  it('keeps the focus when the offered name is taken with the keyboard', async () => {
    const { host, user } = setup(fakeCopyHost('en.json', 'fr.json'));
    await typeName(user, 'fr.json{Enter}');
    await user.keyboard('{Tab}');
    expect(button('Use “fr copy.json”')).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(field()).toHaveValue('fr copy.json');
    expect(field()).toHaveFocus();
    expect(host.created).toHaveLength(1);
    // Enter still held down, now in the field: the browser would send the form.
    expect(fireEvent.keyDown(field(), { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(field(), { key: 'x', repeat: true })).toBe(true);
    await user.keyboard('{Enter}');
    expect(host.created).toMatchObject([{ name: 'fr.json' }, { name: 'fr copy.json' }]);
  });

  it.each([
    [{ reason: 'limit', limit: '5 MB' } as const, 'The file is too large to copy. The limit is 5 MB.'],
    [{ reason: 'failed', message: 'The disk is full.' } as const, 'The copy could not be saved. The disk is full.'],
    [{ reason: 'denied' } as const, 'You can’t add files to this folder.'],
    [{ reason: 'unsupported' } as const, 'Files can’t be duplicated here.'],
    [{ reason: 'invalid-name', message: 'It is reserved.' } as const, 'That name can’t be used here. It is reserved.'],
    // From a host that is newer than this dialog.
    [{ reason: 'quota' } as unknown as Refusal, 'The copy could not be saved.'],
  ])('gives the reason of a refusal (%o) and keeps the name', async (refusal, words) => {
    const { host, user } = setup();
    host.next.refuse = refusal;
    await typeName(user, 'fr.json{Enter}');
    expect(screen.getByRole('alert')).toHaveTextContent(words);
    expect(field()).toHaveValue('fr.json');
    expect(field().getAttribute('aria-invalid')).toBe(String(refusal.reason === 'invalid-name'));
  });
});

describe('a lost reply', () => {
  it('is settled by the receipt of the same operation', async () => {
    const { host, user } = setup();
    host.next.loseReply = true;
    await user.click(button('Create copy'));
    await timeOut();
    expect(host.asked).toEqual([host.created[0].operationId]);
    expect(title()).toBe('Created locales/en copy.json');
    expect(host.created).toHaveLength(1);
    expect(host.opened).toEqual([]);
  });

  it('stays unknown without a receipt, though a file with the name is there', async () => {
    const { host, user, onClose } = setup();
    host.next.loseReply = true;
    await user.click(button('Create copy'));
    host.forgetReceipts();
    await timeOut();
    expect(host.files.has('en copy.json')).toBe(true);
    expect(title()).toBe('Copy status unknown');
    expect(screen.getByRole('heading')).toHaveFocus();
    expect(screen.getByText(/Look for it in Files/)).toHaveTextContent('locales/en copy.json');
    expect(screen.queryByRole('button', { name: /Open|Create/ })).toBeNull();

    await user.click(button('Check again'));
    expect(host.asked).toEqual([host.created[0].operationId, host.created[0].operationId]);
    expect(title()).toBe('Copy status unknown');
    expect(host.created).toHaveLength(1);
    await user.click(button('Close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('is what a port that throws or answers for another operation amounts to', async () => {
    const other = { status: 'created', operationId: 'other', path: '/locales/en copy.json', entry: 'e' } as const;
    for (const create of [
      () => {
        throw new Error('closed');
      },
      async () => other,
    ]) {
      const host = fakeCopyHost();
      const { user, unmount } = setup(host, { port: { ...host.port, create, reconcile: async () => other } });
      await user.click(button('Create copy'));
      expect(title()).toBe('Copy status unknown');
      unmount();
    }
  });

  it('ends the check also when the host answers it with nothing', async () => {
    const host = fakeCopyHost();
    host.next.loseReply = true;
    const reconcile = async () => undefined as unknown as CreateResult;
    const { user } = setup(host, { port: { ...host.port, reconcile } });
    await user.click(button('Create copy'));
    await timeOut();
    expect(screen.getByRole('status')).toHaveTextContent('Still no answer.');
    expect(button('Check again')).toHaveAttribute('aria-disabled', 'false');
  });

  it('is settled by the answer to a check when that comes late', async () => {
    const host = fakeCopyHost();
    host.next.loseReply = true;
    let go!: () => void;
    const slow = new Promise<void>((resolve) => (go = resolve));
    const reconcile = (id: string) => slow.then(() => host.port.reconcile(id));
    const { user } = setup(host, { port: { ...host.port, reconcile } });
    await user.click(button('Create copy'));
    await timeOut();
    expect(screen.getByRole('status')).toHaveTextContent('Checking…');
    await timeOut();
    expect(screen.getByRole('status')).toHaveTextContent('Still no answer.');
    go();
    await settle();
    expect(title()).toBe('Created locales/en copy.json');
  });

  it('is settled by the reply itself when that comes late', async () => {
    const { host, user } = setup();
    let go!: () => void;
    host.next.wait = new Promise((resolve) => (go = resolve));
    await user.click(button('Create copy'));
    await timeOut();
    expect(title()).toBe('Copy status unknown');
    go();
    await settle();
    expect(title()).toBe('Created locales/en copy.json');
  });
});

describe('opening the copy', () => {
  const createdCopy = async (over = {}) => {
    const all = setup(undefined, over);
    await all.user.click(button('Create copy'));
    return all;
  };

  it('waits for the user, whose next Enter does not do it', async () => {
    const { host, user, onClose } = await createdCopy();
    expect(screen.getByRole('heading')).toHaveFocus();
    expect(screen.getByText(/You are still editing/)).toHaveTextContent('en.json');
    await user.keyboard('{Enter}');
    fireEvent.click(button('Open copy'), { detail: 2 }); // the end of a double click
    await settle();
    expect(host.opened).toEqual([]);
    await user.click(button('Open copy'));
    expect(host.opened).toEqual(['/locales/en copy.json']);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('leaves the focus where the user put it when the app renders', async () => {
    const { user, renderAgain, host } = await createdCopy();
    await user.keyboard('{Tab}{Tab}');
    expect(button('Open copy')).toHaveFocus();
    renderAgain();
    expect(button('Open copy')).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(host.opened).toHaveLength(1);
  });

  it('names the file the user was told they are leaving, with its later edits', async () => {
    const { user, change, host } = await createdCopy();
    change({ ...source, token: 't9' });
    await user.click(button('Open copy'));
    expect(host.toOpen).toEqual([
      { copy: expect.objectContaining({ path: '/locales/en copy.json' }), sourceToken: 't9' },
    ]);
  });

  it('is not offered while another file is open, from which the host opens nothing', async () => {
    const { change } = await createdCopy();
    change({ path: '/other/b.md', token: 't9' });
    expect(screen.getByText(/^Another file is open now/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Open copy' })).toBeNull();
    change(source);
    expect(screen.getByText(/You are still editing/)).toHaveTextContent('en.json');
    expect(button('Open copy')).toBeVisible();
  });

  it('says nothing of another file while the host switches, and cannot be closed then', async () => {
    const { host, user, change, onClose } = await createdCopy();
    let go!: () => void;
    host.next.wait = new Promise((resolve) => (go = resolve));
    await user.click(button('Open copy'));
    await user.click(button('Close'));
    expect(fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))).toBe(false);
    act(() => screen.getByRole<HTMLDialogElement>('dialog').close()); // in spite of that
    await settle();
    expect(screen.getByRole('dialog')).toHaveAttribute('open');
    expect(onClose).not.toHaveBeenCalled();
    change({ path: '/locales/en copy.json', token: 't2' });
    expect(screen.queryByText(/^Another file/)).toBeNull();
    go();
    await settle();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['its own words', { status: 'failed', message: 'The disk is full.' }, 'The copy was not opened. The disk is full.'],
    ['nothing', undefined, 'There was no answer. The editor may still switch to the copy.'],
    ['an answer that is not known here', { status: 'busy' }, 'The copy was not opened.'],
  ])('says so when it fails with %s', async (_, answer, words) => {
    const { host, user, onClose } = await createdCopy();
    const open = vi.spyOn(host.port, 'open').mockResolvedValue(answer as OpenResult);
    await user.click(button('Open copy'));
    expect(open).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert')).toHaveTextContent(words);
    expect(button('Open copy')).toHaveAttribute('aria-disabled', 'false');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('stays in the original when that changed, and can be tried again', async () => {
    const { host, user, onClose } = await createdCopy();
    host.next.open = { status: 'source-changed' };
    await user.click(button('Open copy'));
    expect(screen.getByRole('alert')).toHaveTextContent('The original changed');
    expect(onClose).not.toHaveBeenCalled();
    host.next.open = { status: 'opened' };
    // The first of a new pair: a real second try is not taken for a double click.
    fireEvent.click(button('Open copy'), { detail: 1 });
    await settle();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('is not offered for a copy that is gone, whose path stays', async () => {
    const { host, user } = await createdCopy();
    host.next.open = { status: 'target-changed' };
    await user.click(button('Open copy'));
    expect(screen.queryByRole('button', { name: 'Open copy' })).toBeNull();
    expect(title()).toBe('Created locales/en copy.json');
  });

  it('is called off when the time runs out or the dialog closes', async () => {
    for (const end of [timeOut, async (unmount: () => void) => unmount()]) {
      const { host, user, unmount, onClose } = await createdCopy();
      let go!: () => void;
      host.next.wait = new Promise((resolve) => (go = resolve));
      await user.click(button('Open copy'));
      expect(button('Opening copy…')).toHaveAttribute('aria-disabled', 'true');
      await user.click(button('Opening copy…'));
      await end(unmount);
      go();
      await settle();
      expect(host.opened).toEqual([]);
      expect(onClose).not.toHaveBeenCalled();
      unmount();
    }
  });
});

// What the port promises on its own. The dialog usually sees these moments first, but it learns
// of them a render later. `App.duplicate.test.tsx` has the rest.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocumentAccess, DocumentToken } from '../../core/documentIdentity';
import { host, resetHost } from '../../test/fakeHost';
import { siblings } from '../../test/siblingHost';
import { copyToken, createCopyPort, type CopySession, type OpenFile } from './copyPort';

vi.mock('@immediately-run/sdk', async (original) =>
  (await import('../../test/siblingHost')).withSiblings(original),
);

const EN = '/locales/en.json';
const token: DocumentToken = { epoch: 1, mount: 'one', path: EN, generation: 1, revision: 1 };
const request = { operationId: 'mine', name: 'fr.json', sourceToken: copyToken(token) };

/** A port, and the document as the editor has it, to change behind its back. */
function setUp() {
  const now = {
    document: { token, access: 'edit' as DocumentAccess },
    text: { token, bytes: new TextEncoder().encode('{}') },
    save: vi.fn<OpenFile['save']>(async () => ({ status: 'saved' }) as Awaited<ReturnType<OpenFile['save']>>),
    source: Promise.resolve<string | null>(null),
  };
  const session = () =>
    ({
      commands: { getSnapshot: () => now.document },
      file: { snapshot: () => now.text, save: now.save },
      source: now.source,
    }) as unknown as CopySession;
  return { now, port: createCopyPort(session) };
}
const withCopy = async () => {
  const it = setUp();
  const copy = await it.port.create(request);
  if (copy.status !== 'created') throw new Error(JSON.stringify(copy));
  const open = (signal = new AbortController().signal) =>
    it.port.open({ copy, sourceToken: request.sourceToken }, signal);
  return { ...it, open };
};
const edited = { token: { ...token, revision: 2 }, access: 'edit' as DocumentAccess };
const opened = () => host.calls.filter((call) => call === 'openSibling');

beforeEach(() => {
  siblings.reset();
  resetHost({ [EN]: '{}' });
});

describe('create', () => {
  it.each([
    ['another text than the dialog showed', edited, { reason: 'stale' }],
    ['a read-only file', { token, access: 'read-only' as const }, { reason: 'denied' }],
    ['a conflict', { token, access: 'conflict' as const }, { message: 'The original changed on disk. Choose a version of it first.' }],
  ])('asks the host for nothing with %s', async (_, document, refusal) => {
    const { now, port } = setUp();
    now.document = document;
    expect(await port.create(request)).toMatchObject({ status: 'refused', ...refusal });
    expect(host.calls).toEqual([]);
  });

  it('asks for nothing if the text is of another file than the view', async () => {
    const { now, port } = setUp();
    now.text.token = { ...token, path: '/notes.md' };
    expect(await port.create(request)).toMatchObject({ status: 'refused', reason: 'stale' });
    expect(host.calls).toEqual([]);
  });

  it('creates nothing if the editor was pointed elsewhere while the host prepared', async () => {
    const { now, port } = setUp(); // whose host never said what it calls the file
    const result = port.create(request);
    now.document = { token: { ...token, epoch: 2 }, access: 'edit' };
    expect(await result).toMatchObject({ status: 'refused', reason: 'stale' });
    expect([...siblings.created]).toEqual([]);
  });
});

describe('open', () => {
  it('neither saves nor opens from a text that is not the one in the request', async () => {
    const { now, open } = await withCopy();
    now.document = edited;
    expect(await open()).toEqual({ status: 'source-changed' });
    expect(now.save).not.toHaveBeenCalled();
    expect(opened()).toEqual([]);
  });

  it('does not open after an edit that was made while the original was saved', async () => {
    const { now, open } = await withCopy();
    now.save.mockImplementation(async () => {
      now.document = edited;
      return { status: 'saved' } as Awaited<ReturnType<OpenFile['save']>>;
    });
    expect(await open()).toEqual({ status: 'source-changed' });
    expect(opened()).toEqual([]);
  });

  it('opens nothing after the dialog has given up on the save', async () => {
    const { now, open } = await withCopy();
    const waiting = new AbortController();
    now.save.mockImplementation(async () => {
      waiting.abort();
      return { status: 'saved' } as Awaited<ReturnType<OpenFile['save']>>;
    });
    expect(await open(waiting.signal)).toEqual({ status: 'failed' });
    expect(opened()).toEqual([]);
  });

  it('does not call it a failure if the host cannot say', async () => {
    const { open } = await withCopy();
    siblings.receipts.clear();
    expect(await open()).toEqual({ status: 'unknown' });
  });

  it('says so if the host has another file open', async () => {
    const { open } = await withCopy();
    host.activeFile = '/notes.md';
    expect(await open()).toEqual({ status: 'failed', message: 'Another file or project is open now.' });
  });
});

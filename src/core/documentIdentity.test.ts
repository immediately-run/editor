import { describe, expect, it } from 'vitest';
import {
  applyExternalChange,
  applyExternalDelete,
  applyEdit,
  applyOwnWriteEcho,
  markSaved,
  openBuffer,
  resolveKeepMine,
  resolveTakeTheirs,
} from './buffer';
import {
  resolveAccess,
  sameDocument,
  sameToken,
  startsNewDocument,
  type DocumentToken,
} from './documentIdentity';

const token: DocumentToken = { epoch: 1, mount: 'm', path: '/a', generation: 2, revision: 3 };

describe('document tokens', () => {
  it.each([
    ['epoch', { epoch: 9 }],
    ['mount', { mount: 'other' }],
    ['path', { path: '/b' }],
    ['generation', { generation: 9 }],
  ])('a different %s is a different document', (_name, change) => {
    expect(sameDocument(token, { ...token, ...change })).toBe(false);
    expect(sameToken(token, { ...token, ...change })).toBe(false);
  });

  it('a later revision is the same document but not the same token', () => {
    expect(sameDocument(token, { ...token, revision: 4 })).toBe(true);
    expect(sameToken(token, { ...token, revision: 4 })).toBe(false);
    expect(sameToken(token, { ...token })).toBe(true);
  });
});

describe('resolveAccess', () => {
  it.each([
    [{ loaded: true, conflict: false, writable: true }, 'edit'],
    [{ loaded: true, conflict: true, writable: true }, 'conflict'],
    [{ loaded: true, conflict: false, writable: false }, 'read-only'],
    [{ loaded: true, conflict: true, writable: false }, 'read-only'],
    [{ loaded: false, conflict: false, writable: true }, 'unavailable'],
    [{ loaded: false, conflict: true, writable: false }, 'unavailable'],
  ] as const)('%o is %s', (input, access) => {
    expect(resolveAccess(input)).toBe(access);
  });
});

describe('startsNewDocument', () => {
  const clean = openBuffer('/a', 'one');
  const dirty = applyEdit(clean, 'mine');
  const conflicted = applyExternalChange(dirty, 'theirs');

  it('is true for text that came from outside', () => {
    expect(startsNewDocument(null, clean)).toBe(true);
    expect(startsNewDocument(clean, openBuffer('/b', 'one'))).toBe(true);
    expect(startsNewDocument(clean, applyExternalChange(clean, 'two'))).toBe(true);
    expect(startsNewDocument(conflicted, resolveTakeTheirs(conflicted))).toBe(true);
    const gone = applyExternalDelete(clean);
    expect(startsNewDocument(gone, applyExternalChange(gone, 'one'))).toBe(true);
  });

  it('is false while the text on screen stays the user’s own', () => {
    expect(startsNewDocument(dirty, conflicted)).toBe(false);
    expect(startsNewDocument(conflicted, resolveKeepMine(conflicted))).toBe(false);
    expect(startsNewDocument(dirty, applyOwnWriteEcho(dirty, 'mine'))).toBe(false);
    expect(startsNewDocument(dirty, markSaved(dirty))).toBe(false);
    expect(startsNewDocument(dirty, applyExternalChange(dirty, 'mine'))).toBe(false);
  });
});

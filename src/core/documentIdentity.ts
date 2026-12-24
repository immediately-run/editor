// Which document the editor view is showing, as values other code can hold and compare
// (EDITOR_TEXT_EDITING_SPEC §6 "Document identity"). A path is not enough: A → B → A
// shows the same path twice with a different history, and two mounts can hold the same
// path. A command that was prepared for one document must never land in another, so it
// carries a token and the token is compared when the command runs.

import type { FileBuffer } from './buffer';

/** One loaded document. Two of these are the same document only if all fields match. */
export interface DocumentIdentity {
  /** Counts the times the host pointed the editor at a file or a working tree. */
  epoch: number;
  /** The working tree the text came from ({@link TreeBinding.key}). */
  mount: string;
  /** Repo-relative path. */
  path: string;
  /** Counts the texts the editor took from outside: every load, every silent reload of
   *  a file changed elsewhere, every "take theirs". It never repeats. */
  generation: number;
}

/** A document at one moment. `revision` changes with every change of the text and with
 *  every change of what the user may do to it, and never repeats. */
export interface DocumentToken extends DocumentIdentity {
  revision: number;
}

export function sameDocument(a: DocumentIdentity, b: DocumentIdentity): boolean {
  return (
    a.epoch === b.epoch &&
    a.mount === b.mount &&
    a.path === b.path &&
    a.generation === b.generation
  );
}

export function sameToken(a: DocumentToken, b: DocumentToken): boolean {
  return sameDocument(a, b) && a.revision === b.revision;
}

/** What may be done to the document in the view right now. Only `edit` lets the text
 *  change. The others say why not, so that a disabled button can explain itself. */
export type DocumentAccess =
  | 'edit'
  /** A read-only tree: find, select and copy still work. */
  | 'read-only'
  /** The file changed on disk under unsaved edits and the user has not chosen yet. */
  | 'conflict'
  /** The view still shows a document that is no longer the active one: the next file is
   *  loading, an image covers the pane, or the working tree was withdrawn. */
  | 'unavailable';

export function resolveAccess(input: {
  /** The buffer belongs to the file and tree the host is pointing at now. */
  loaded: boolean;
  conflict: boolean;
  writable: boolean;
}): DocumentAccess {
  if (!input.loaded) return 'unavailable';
  if (!input.writable) return 'read-only';
  return input.conflict ? 'conflict' : 'edit';
}

/** Whether going from `prev` to `next` puts text in the buffer that the user did not
 *  type, which starts a new generation. An edit is not such a step and is never passed
 *  here. "Keep mine" and the echo of our own save leave the text alone, so undo
 *  survives them. */
export function startsNewDocument(prev: FileBuffer | null, next: FileBuffer): boolean {
  return (
    prev === null ||
    prev.path !== next.path ||
    prev.buffer !== next.buffer ||
    (prev.vanished && !next.vanished)
  );
}

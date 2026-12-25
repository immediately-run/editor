// The one way for a toolbar, a search panel or a dialog to act on the document in the
// view (EDITOR_TEXT_EDITING_SPEC §6). Such a caller works from what it saw a moment ago.
// By the time it acts, the file may have been switched, reloaded or locked. So every
// command names the document it was meant for, and is refused if that is gone.
//
// CodeMirrorView feeds this object; everyone else reads `getSnapshot` / `subscribe`
// (the shape `useSyncExternalStore` takes) and calls the commands.

import { redo, redoDepth, selectAll, undo, undoDepth } from '@codemirror/commands';
import type { EditorState, TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import {
  sameDocument,
  sameToken,
  type DocumentAccess,
  type DocumentIdentity,
  type DocumentToken,
} from '../core/documentIdentity';
import type { ScrollPosition } from './sameLine';
import type { SearchKeys } from './search/keys';
import { dropSearch, roomAroundLine, searchPlace, type SearchPlace } from './search/searchPlace';

export interface DocumentSnapshot {
  /** The same object until the text or the access changes. */
  token: DocumentToken;
  access: Exclude<DocumentAccess, 'unavailable'>;
  /** The main selection, in UTF-16 offsets. */
  selection: { anchor: number; head: number };
  undoDepth: number;
  redoDepth: number;
  /** Where an open search is, or `null`. */
  search: SearchPlace | null;
}

export class DocumentCommands {
  private view: EditorView | null = null;
  private identity: DocumentIdentity | null = null;
  private access: DocumentAccess = 'unavailable';
  /** Never reset: a view that is torn down and built again can show the same document
   *  with other text, and an old token must not fit it. */
  private revision = 0;
  private snapshot: DocumentSnapshot | null = null;
  private listeners = new Set<() => void>();
  /** What Ctrl+F and Escape do in the text, while there is a Find to do it. */
  searchKeys: SearchKeys | null = null;

  // --- for callers -----------------------------------------------------------

  /** The document as it is now, or `null` when there is none to act on. The object
   *  stays the same until something in it changes. */
  getSnapshot = (): DocumentSnapshot | null => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Apply `spec` if the document is exactly as it was when `token` was read: offsets
   *  in `spec` mean nothing in any other text. Moving the selection also works where
   *  editing does not. A function can look at the state first, and return `null` to
   *  leave it alone. It also gets `roomAroundLine`. Returns whether something was applied. */
  dispatch = (
    token: DocumentToken,
    spec: TransactionSpec | ((state: EditorState, room: number) => TransactionSpec | null),
  ): boolean => {
    const view = this.view;
    if (!view || !this.snapshot || !sameToken(token, this.snapshot.token)) return false;
    const wanted = typeof spec === 'function' ? spec(view.state, roomAroundLine(view)) : spec;
    if (!wanted || (wanted.changes !== undefined && !this.canEdit(view))) return false;
    view.dispatch(wanted);
    return true;
  };

  /** Look something up in the document, or `null` if it is not the one `token` names. */
  read = <T>(token: DocumentToken, look: (state: EditorState) => T): T | null =>
    this.view && this.snapshot && sameToken(token, this.snapshot.token) ? look(this.view.state) : null;

  /** Scrolls back to where the document is now. */
  scrollPosition = (document: DocumentIdentity): ScrollPosition | null =>
    this.viewOf(document)?.scrollSnapshot() ?? null;

  /** Whether an input method has text open in the document. There is no event for its end
   *  that every browser sends. */
  isComposing = (): boolean => this.view?.composing ?? false;

  /** Undo the user's last edit of this document. A later edit of the same document
   *  does not refuse it: undo always means the latest one. */
  undo = (document: DocumentIdentity): boolean => {
    const view = this.viewOf(document);
    return view !== null && this.readyForHistory(view) && undo(view);
  };

  redo = (document: DocumentIdentity): boolean => {
    const view = this.viewOf(document);
    return view !== null && this.readyForHistory(view) && redo(view);
  };

  selectAll = (document: DocumentIdentity): boolean => {
    const view = this.viewOf(document);
    return view !== null && selectAll(view);
  };

  /** Put the keyboard in the text. */
  focus = (document: DocumentIdentity): boolean => {
    const view = this.viewOf(document);
    view?.focus();
    return view !== null;
  };

  private viewOf(document: DocumentIdentity): EditorView | null {
    return this.snapshot && sameDocument(document, this.snapshot.token) ? this.view : null;
  }

  /** A phone's keyboard keeps the word being typed open as a composition, which is just
   *  when Undo is wanted. Leaving the text ends it. */
  private readyForHistory(view: EditorView): boolean {
    if (this.access === 'edit') this.endComposition();
    return this.canEdit(view);
  }

  endComposition(): void {
    if (!this.view?.composing) return;
    this.view.contentDOM.blur();
    this.view.focus();
  }

  private canEdit(view: EditorView): boolean {
    // Changing the text under an input method's open composition breaks it.
    return this.access === 'edit' && !view.composing;
  }

  // --- for CodeMirrorView ----------------------------------------------------

  /** The view now shows `identity` with a state of its own. */
  show(view: EditorView, identity: DocumentIdentity, access: DocumentAccess): void {
    this.view = view;
    this.identity = identity;
    this.access = access;
    this.refresh(true);
  }

  /** Changing the access makes older tokens invalid, so that something confirmed before
   *  access was lost does not run because access came back. */
  setAccess(access: DocumentAccess): void {
    if (access === this.access) return;
    this.access = access;
    this.refresh(true);
    // Whoever kept a search there has just been told that the document is gone, and cannot
    // reach it any more. The view may well show the same state again.
    const gone = access === 'unavailable' && this.view && dropSearch(this.view.state);
    if (gone) this.view?.dispatch(gone);
  }

  /** A transaction changed the text, the selection or the search of `view`. */
  changed(view: EditorView, docChanged: boolean): void {
    if (view === this.view) this.refresh(docChanged);
  }

  /** `view` is being destroyed. */
  hide(view: EditorView): void {
    if (view !== this.view) return;
    this.view = null;
    this.identity = null;
    this.access = 'unavailable';
    this.refresh(true);
  }

  private refresh(newRevision: boolean): void {
    if (newRevision) this.revision += 1;
    if (this.view && this.identity && this.access !== 'unavailable') {
      const { state } = this.view;
      const { anchor, head } = state.selection.main;
      this.snapshot = {
        token:
          this.snapshot?.token.revision === this.revision
            ? this.snapshot.token
            : { ...this.identity, revision: this.revision },
        access: this.access,
        selection: { anchor, head },
        undoDepth: undoDepth(state),
        redoDepth: redoDepth(state),
        search: searchPlace(state),
      };
    } else {
      this.snapshot = null;
    }
    for (const listener of [...this.listeners]) listener();
  }
}

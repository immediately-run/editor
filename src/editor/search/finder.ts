// Find in the open file (EDITOR_TEXT_EDITING_SPEC §4): what is being looked for, and the scan
// that answers it. Where the search is in the text is the editor's to keep, see
// `searchPlace.ts`. The bar shows `getView()` and calls the commands.
//
// Every edit, reload or new query starts a new scan and drops the one before. A result says
// which text it is for, and is refused by any other. Nothing here writes, asks the host or
// remembers a query.

import type { EditorState } from '@codemirror/state';
import type { DocumentSnapshot, DocumentCommands } from '../documentCommands';
import type { DocumentToken } from '../../core/documentIdentity';
import { MatchScanner, type ScanResult } from './matches';
import {
  currentIndex,
  dropSearch,
  endSearch,
  foundMatches,
  moveOn,
  resumeSearch,
  searchAgain,
  showMatch,
  startSearch,
  type Direction,
} from './searchPlace';

export interface FindInputs {
  query: string;
  matchCase: boolean;
  wholeWord: boolean;
}

export interface FindView {
  inputs: Readonly<FindInputs>;
  /** `empty`: there is nothing to look for. `unavailable`: this browser cannot tell where
   *  the characters of this text end. */
  status: 'empty' | 'searching' | 'found' | 'unavailable';
  /** Every match in the text as it is now, or `null` while that is not known. */
  scan: (ScanResult<DocumentToken> & { status: 'complete' }) | null;
  /** The index of the current match. */
  current: number | null;
  /** The last step started over from this end. */
  wrapped: Direction | null;
  /** Counts the times the user asked for Find. */
  opened: number;
  /** Counts the times the user asked for another match. */
  moves: number;
}

const NOTHING: FindInputs = { query: '', matchCase: false, wholeWord: false };
/** How often to look whether an input method has finished. */
const COMPOSING_MS = 100;

export class Finder {
  private readonly commands: DocumentCommands;
  private readonly scanner = new MatchScanner<DocumentToken>();
  private inputs: FindInputs | null = null;
  /** The file being searched, in the numbering of `DocumentIdentity`. */
  private epoch = 0;
  /** The editor as it last was with this search, for when the file is reloaded. */
  private last: EditorState | null = null;
  /** The text that was scanned last, or is being scanned. */
  private scanned: DocumentToken | null = null;
  private result: ScanResult<DocumentToken> | null = null;
  private opened = 0;
  private moves = 0;
  private view: FindView | null = null;
  private waiting: ReturnType<typeof setTimeout> | undefined;
  private listeners = new Set<() => void>();
  /** What the key for replacing does, while there is something to do it. */
  openReplace: (() => boolean) | null = null;

  constructor(commands: DocumentCommands) {
    this.commands = commands;
  }

  /** Follow the document until the returned function is called. */
  connect = (): (() => void) => {
    const { commands } = this;
    const keys = { open: this.open, close: this.close, replace: () => this.openReplace?.() ?? false };
    commands.searchKeys = keys;
    const stop = commands.subscribe(this.follow);
    return () => {
      stop();
      if (commands.searchKeys === keys) commands.searchKeys = null;
      this.reset();
      const now = commands.getSnapshot();
      if (now) commands.dispatch(now.token, dropSearch);
    };
  };

  /** `null` while Find is closed. The same object until something changes. */
  getView = (): FindView | null => this.view;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Open Find on the selected text, if that is within a line. If it is open already, it
   *  keeps its query. Returns whether there is a document to search. */
  open = (): boolean => {
    const { commands } = this;
    const now = commands.getSnapshot();
    if (!now) return false;
    this.opened += 1;
    if (!this.inputs) {
      const { anchor, head } = now.selection;
      const selected = commands.read(now.token, ({ doc }) => {
        const [from, to] = anchor < head ? [anchor, head] : [head, anchor];
        return doc.lineAt(from).to >= to ? doc.sliceString(from, to) : '';
      });
      this.inputs = { ...NOTHING, query: selected ?? '' };
      this.epoch = now.token.epoch;
      this.scanned = null;
      const back = commands.scrollPosition(now.token);
      commands.dispatch(now.token, (state) => startSearch(state, back));
    }
    this.follow();
    return true;
  };

  /** Close Find, with the current match selected or, without one, back where the user was.
   *  Returns whether it was open. */
  close = (): boolean => {
    if (!this.inputs) return false;
    this.commands.endComposition();
    const now = this.commands.getSnapshot();
    this.reset();
    if (now) this.commands.dispatch(now.token, endSearch);
    return true;
  };

  /** Look for something else, or in another way. */
  search = (change: Partial<FindInputs>): void => {
    const now = this.commands.getSnapshot();
    if (!this.inputs || !now) return;
    const next = { ...this.inputs, ...change };
    if ((Object.keys(next) as Array<keyof FindInputs>).every((key) => next[key] === this.inputs?.[key])) return;
    this.inputs = next;
    this.scanned = null;
    this.commands.dispatch(now.token, searchAgain);
    this.follow();
  };

  /** Go to the next or previous match. While the search is running, that waits for it. */
  move = (direction: Direction): void => {
    if (!this.inputs?.query) return;
    this.moves += 1;
    this.commands.endComposition();
    const now = this.commands.getSnapshot();
    if (now) this.commands.dispatch(now.token, (state, room) => moveOn(state, direction, room));
    this.follow();
  };

  /** Go to the match at `index` of the result, or to none of them. See `showMatch`. */
  show = (index: number | null, from?: number): void => {
    const now = this.commands.getSnapshot();
    if (now) this.commands.dispatch(now.token, (state, room) => showMatch(state, index, room, from));
  };

  /** Something may have changed: the document, the inputs or the result. */
  private follow = (): void => {
    const now = this.commands.getSnapshot();
    // For good: it must not open by itself when that file comes back.
    if (this.inputs && now?.token.epoch !== this.epoch) this.reset();
    if (this.inputs && now) {
      const { last } = this;
      // The file was reloaded. This call comes back here, with a place.
      if (!now.search && last) {
        this.commands.dispatch(now.token, (state) => resumeSearch(state, last));
        return;
      }
      this.last = now.search && this.commands.read(now.token, (state) => state);
      if (now.token !== this.scanned) void this.scan(now.token, this.inputs);
      this.refresh(now, this.inputs);
    }
  };

  private async scan(token: DocumentToken, inputs: FindInputs): Promise<void> {
    this.scanner.cancel();
    this.result = null;
    clearTimeout(this.waiting);
    if (this.commands.isComposing()) {
      this.waiting = setTimeout(this.follow, COMPOSING_MS);
      return;
    }
    this.scanned = token;
    if (!inputs.query) return;
    const text = this.commands.read(token, ({ doc }) => doc.toString());
    if (text === null) return;
    const result = await this.scanner.scan({ ...inputs, text, token });
    if (result.status === 'cancelled' || token !== this.scanned) return;
    this.result = result;
    this.commands.dispatch(token, (state, room) =>
      result.status === 'complete' ? foundMatches(state, result.matches, room) : searchAgain(state),
    );
    this.follow();
  }

  private refresh({ search }: DocumentSnapshot, inputs: FindInputs): void {
    const { result, opened, moves } = this;
    const scan = result?.status === 'complete' ? result : null;
    const next: FindView = {
      inputs,
      status: !inputs.query ? 'empty' : scan ? 'found' : result?.status === 'unavailable' ? 'unavailable' : 'searching',
      scan,
      current: scan && search ? currentIndex(search) : null,
      wrapped: search?.wrapped ?? null,
      opened,
      moves,
    };
    const last = this.view;
    if (last && (Object.keys(next) as Array<keyof FindView>).every((key) => next[key] === last[key])) return;
    this.view = next;
    this.emit();
  }

  private reset(): void {
    this.scanner.cancel();
    clearTimeout(this.waiting);
    this.inputs = this.scanned = this.result = this.last = null;
    if (!this.view) return;
    this.view = null;
    this.emit();
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

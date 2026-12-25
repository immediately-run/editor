// Replace in the open file (EDITOR_TEXT_EDITING_SPEC §4): what is to be put in place of the
// matches that `Finder` has, and what became of it. `replacement.ts` makes the change. The row,
// the entries in Options and the confirmation show `getView()` and call the commands.
//
// It lives and ends with the search. Every command looks at the document and the result again
// when it runs, so a control that shows an old state can do nothing wrong.

import { sameToken, type DocumentToken } from '../../core/documentIdentity';
import { replacedLabel, replaceRefusals, type ReplaceRefusals } from '../../core/replaceStatus';
import { accessRefusal } from '../../core/toolbar';
import type { DocumentCommands, DocumentSnapshot } from '../documentCommands';
import type { Finder, FindInputs, FindView } from './finder';
import {
  applyReplacement,
  canUndoReplacement,
  nextToReplace,
  previewAll,
  previewOne,
  undoReplacement,
  type ReplacementPreview,
  type ReplacementReceipt,
} from './replacement';

export type Side = 'find' | 'with';

export interface ReplaceView {
  /** Whether there is a row for it. */
  shown: boolean;
  replacement: string;
  /** Which of the two fields is in use, for a pane that has room for one. */
  side: Side;
  /** Counts the times that With was given the focus. */
  focused: number;
  /** What was done, for as long as it can be undone from here. `last`: there is no other match
   *  to go to. `find` is what the user had looked for until then. */
  done: { receipt: ReplacementReceipt; last: boolean; find: FindView } | null;
  /** "Replace all" waits for an answer. */
  asking: Question | null;
}

export interface Question {
  preview: ReplacementPreview;
  /** How many matches stay because they already read like the replacement. */
  kept: number;
  /** The document is no longer the one that was asked about, and never will be again. */
  stale: boolean;
}

const CLOSED: ReplaceView = { shown: false, replacement: '', side: 'find', focused: 0, done: null, asking: null };
const NOTHING_DONE = 'Nothing was replaced';

export class Replacer {
  private readonly commands: DocumentCommands;
  private readonly finder: Finder;
  private readonly announce: (message: string) => void;
  private view = CLOSED;
  /** How often Find had been asked for, see `FindView`. */
  private opened = 0;
  /** The last replacement, also when its message is gone. */
  private receipt: ReplacementReceipt | null = null;
  /** Where the search was in the text before that. */
  private before: number | null = null;
  /** Where to go once the changed text has been searched, unless the user goes on first. */
  private then: {
    token: DocumentToken;
    selection: DocumentSnapshot['selection'];
    inputs: FindInputs;
    moves: number;
    go(find: FindView): void;
  } | null = null;
  private listeners = new Set<() => void>();

  constructor(commands: DocumentCommands, finder: Finder, announce: (message: string) => void) {
    this.commands = commands;
    this.finder = finder;
    this.announce = announce;
  }

  /** Follow the search until the returned function is called. */
  connect = (): (() => void) => {
    const { commands, finder, open } = this;
    finder.openReplace = open;
    const stops = [finder.subscribe(this.follow), commands.subscribe(this.follow)];
    return () => {
      for (const stop of stops) stop();
      if (finder.openReplace === open) finder.openReplace = null;
      this.reset();
    };
  };

  /** The same object until something changes. */
  getView = (): ReplaceView => this.view;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Open Find with the row for replacing. The focus goes to the first field that still needs
   *  something. Where the text can't be changed, this only opens Find and says why. Returns
   *  whether there is a document to search. */
  open = (): boolean => {
    const { commands, finder } = this;
    const now = commands.getSnapshot();
    if (!now) return false;
    const refusal = accessRefusal('replace', now.access);
    const query = finder.getView()?.inputs.query;
    if (refusal || !query) finder.open();
    if (refusal) this.announce(refusal);
    else this.show(query ? 'with' : 'find');
    return true;
  };

  hide = (): void => this.set({ ...CLOSED, replacement: this.view.replacement });

  /** Put the focus in one of the fields. */
  edit = (side: Side): void => {
    this.show(side);
    if (side === 'find') this.finder.open();
  };

  /** The user has gone to one of the fields. */
  use = (side: Side): void => {
    if (side !== this.view.side) this.set({ side });
  };

  type = (replacement: string): void => this.set({ replacement });

  refusals = (): ReplaceRefusals => {
    const find = this.finder.getView();
    const { access } = this.commands.getSnapshot() ?? { access: 'unavailable' };
    const { scan = null, current = null } = find ?? {};
    const match = scan && current !== null ? scan.matches.at(current) : null;
    const same = match !== null && scan?.request.text.slice(match.from, match.to) === this.view.replacement;
    return replaceRefusals(
      access,
      { status: 'empty', current: null, wrapped: null, ...find, count: scan?.matches.length ?? null },
      same,
    );
  };

  /** Replace the current match and go to the next one that was there before. */
  replace = (): void => {
    const { find, refusal } = this.ready('one');
    if (refusal || !find?.scan || find.current === null) return this.announce(refusal ?? NOTHING_DONE);
    const { replacement } = this.view;
    const preview = previewOne(find.scan, find.current, replacement, this.receipt);
    this.apply(preview, find);
  };

  /** Ask whether to replace every match. */
  ask = (): void => {
    const { find, refusal } = this.ready('all');
    if (refusal || !find?.scan) return this.announce(refusal ?? NOTHING_DONE);
    const preview = previewAll(find.scan, this.view.replacement, find.current ?? 0);
    if (!preview) return this.announce('Every match already reads like that');
    this.set({ asking: { preview, kept: find.scan.matches.length - preview.ranges.length, stale: false } });
  };

  cancel = (): void => this.set({ asking: null });

  /** Yes, replace what was shown. */
  confirm = (): void => {
    const { asking } = this.view;
    const find = this.finder.getView();
    if (!asking || !find) return;
    if (this.apply(asking.preview, find)) this.set({ asking: null });
    else this.set({ asking: { ...asking, stale: true } });
  };

  /** Undo what `done` is about. */
  undo = (): void => {
    const { before } = this;
    const find = this.finder.getView();
    const { done } = this.view;
    if (!find || !done || !undoReplacement(this.commands, done.receipt)) {
      return this.announce('Can’t undo right now');
    }
    this.announce('Undone');
    // The text has jumped to where the user's selection was.
    this.afterSearch(find, ({ scan }) => {
      if (before === null || !scan) return;
      const index = scan.matches.indexFrom(before);
      if (index < scan.matches.length) this.finder.show(index);
    });
  };

  /** Only the message goes. The change can still be undone like any other. */
  dismiss = (): void => this.set({ done: null });

  /** Ends an open word in the text, which could change it, and then looks. */
  private ready(action: 'one' | 'all') {
    this.commands.endComposition();
    return { find: this.finder.getView(), refusal: this.refusals()[action] };
  }

  private show(side: Side): void {
    this.set({ shown: true, side, focused: this.view.focused + (side === 'with' ? 1 : 0) });
    // The row takes its height from the text.
    const current = this.finder.getView()?.current ?? null;
    if (current !== null) this.finder.show(current);
  }

  private apply(preview: ReplacementPreview | null, find: FindView): boolean {
    const { replacement } = this.view;
    const before = find.scan && find.current !== null ? find.scan.matches.at(find.current).from : null;
    const receipt = preview && applyReplacement(this.commands, preview, { ...find.inputs, replacement });
    if (!receipt) {
      this.announce(NOTHING_DONE);
      return false;
    }
    this.receipt = receipt;
    this.before = before;
    this.set({ done: { receipt, last: false, find } });
    this.announce(replacedLabel(replacement, receipt.count, false));
    if (receipt.action === 'all') return true;
    this.afterSearch(find, ({ scan }) => {
      if (!scan) return;
      // What was just inserted is not up next, also if it has matches in it.
      const next = nextToReplace(scan, receipt);
      this.finder.show(next, receipt.end);
      if (next !== null) return;
      this.set({ done: { receipt, last: true, find } });
      this.announce(replacedLabel(replacement, receipt.count, true));
    });
    return true;
  }

  private afterSearch({ inputs, moves }: FindView, go: (find: FindView) => void): void {
    const now = this.commands.getSnapshot();
    this.then = now && { token: now.token, selection: now.selection, inputs, moves, go };
  }

  private follow = (): void => {
    const now = this.commands.getSnapshot();
    const find = this.finder.getView();
    if (!find) return this.reset();
    const { shown, side, done, asking } = this.view;
    // The query is wanted, which a low pane hides while With is in use.
    if (find.opened !== this.opened && shown && side === 'with') this.set({ side: 'find' });
    this.opened = find.opened;
    if (done && !canUndoReplacement(this.commands, done.receipt)) this.set({ done: null });
    if (asking && !asking.stale && !(now && sameToken(now.token, asking.preview.token))) {
      this.set({ asking: { ...asking, stale: true } });
    }
    const { then } = this;
    if (!then) return;
    const { token, selection, inputs, moves } = then;
    // A click in the text or a jump to a build error moves the selection. The search never does.
    const stayed =
      now !== null &&
      sameToken(now.token, token) &&
      now.selection.anchor === selection.anchor &&
      now.selection.head === selection.head;
    if (!stayed || find.inputs !== inputs || find.moves !== moves) this.then = null;
    else if (find.scan && sameToken(find.scan.request.token, token)) {
      this.then = null;
      then.go(find);
    }
  };

  private reset(): void {
    this.then = this.receipt = this.before = null;
    if (this.view === CLOSED) return;
    const { asking } = this.view;
    this.set(CLOSED);
    if (asking) this.announce(NOTHING_DONE);
  }

  private set(change: Partial<ReplaceView>): void {
    this.view = change === CLOSED ? CLOSED : { ...this.view, ...change };
    for (const listener of [...this.listeners]) listener();
  }
}

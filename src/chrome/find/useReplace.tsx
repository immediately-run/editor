// Replace in the Find bar: its row, its entries in More and Options, and its confirmation.

import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { baseName } from '../../core/baseName';
import { isStructured, replaceOneLabel, replaceVerb } from '../../core/replaceStatus';
import { accessRefusal, shortcut } from '../../core/toolbar';
import type { Finder, FindView } from '../../editor/search/finder';
import { Replacer, type Side } from '../../editor/search/replacer';
import type { MenuEntry, ToolbarHost } from '../toolbar/feature';
import { APPLE } from '../toolbar/platform';
import { ReplaceDialog } from './ReplaceDialog';
import type { ReplaceRowProps } from './ReplaceRow';

export interface ReplaceHost extends ToolbarHost {
  finder: Finder;
  /** What Find has found, or `null` while it is closed. */
  find: FindView | null;
}

export interface ReplaceExtension {
  /** The entry in More. */
  opener: MenuEntry;
  open(): void;
  /** The field in use, or `null` while Find has only its own. */
  side: Side | null;
  /** Go to a field. */
  edit(side: Side): void;
  /** The user went to a field. */
  use(side: Side): void;
  /** What to show under the Find row, or `null`. Escape works there as it does in Find. */
  row: Omit<ReplaceRowProps, 'endWord'> | null;
  /** The last change left no match to go to, and the user has not looked for one since. */
  finished: boolean;
  /** Undoes the last replacement, or `null` once something else has changed. */
  undo: (() => void) | null;
  /** Entries in Options. */
  entries: MenuEntry[];
  dialog: ReactNode;
}

const KEYS = shortcut(APPLE ? 'Alt+F' : 'H', APPLE);

export function useReplace({ commands, snapshot, path, announce, finder, find }: ReplaceHost): ReplaceExtension {
  const [replacer] = useState(() => new Replacer(commands, finder, announce));
  useEffect(() => replacer.connect(), [replacer]);
  const view = useSyncExternalStore(replacer.subscribe, replacer.getView);
  const { shown, replacement, side, asking } = view;
  const access = snapshot?.access ?? 'unavailable';
  const locked = accessRefusal('replace', access);
  const refusals = replacer.refusals();
  const { done } = view;
  const finished = done !== null && (done.last || done.receipt.action === 'all');

  return {
    opener: {
      label: 'Find and replace',
      shortcut: KEYS,
      refusal: locked,
      run: () => (locked ? announce(locked) : replacer.open()),
    },
    open: replacer.open,
    side: shown ? side : null,
    edit: replacer.edit,
    use: replacer.use,
    row: shown ? { replacer, view, refusals } : null,
    finished: finished && find?.inputs === done.find.inputs && find.moves === done.find.moves,
    undo: done && replacer.undo,
    entries: shown
      ? [
          {
            label: replaceOneLabel(replacement),
            shortcut: 'Enter',
            refusal: refusals.one,
            standIn: side === 'find' ? 'low' : 'small',
            run: replacer.replace,
          },
          { label: 'Hide replacement', run: replacer.hide },
          { label: `${replaceVerb(replacement).now} all…`, refusal: refusals.all, run: replacer.ask },
        ]
      : [
          {
            label: 'Show replacement',
            shortcut: KEYS,
            refusal: locked,
            run: () => (locked ? announce(locked) : replacer.edit('with')),
          },
        ],
    dialog: find && asking && (
      <ReplaceDialog
        question={asking}
        access={access}
        file={baseName(path)}
        structured={isStructured(path)}
        onConfirm={replacer.confirm}
        onClose={replacer.cancel}
      />
    ),
  };
}

// What the toolbar's controls say, and where its menu goes (EDITOR_TEXT_EDITING_SPEC §3).

import type { DocumentAccess } from './documentIdentity';

/** Why the text cannot be changed, or its file duplicated, now, for a control's tooltip and for a screen reader, or
 *  `null` if it can. */
export function accessRefusal(verb: 'undo' | 'redo' | 'replace' | 'duplicate', access: DocumentAccess): string | null {
  switch (access) {
    case 'read-only':
      return `Can’t ${verb}: this file is read-only`;
    case 'conflict':
      return `Can’t ${verb} until you choose a version of this file`;
    case 'unavailable':
      return `Can’t ${verb} while the file is loading`;
    case 'edit':
      return null;
  }
}

/** Why a history control does nothing now, or `null` if it works. */
export function historyRefusal(
  verb: 'undo' | 'redo',
  document: { access: DocumentAccess; undoDepth: number; redoDepth: number },
): string | null {
  return accessRefusal(verb, document.access) ?? (document[`${verb}Depth`] > 0 ? null : `Nothing to ${verb}`);
}

/** A key as people see it on their keyboard: `shortcut('Shift+Z', true)` is `⇧⌘Z`. The
 *  platform's command key is implied. */
export function shortcut(key: string, apple: boolean): string {
  if (!apple) return `Ctrl+${key}`;
  if (key.startsWith('Shift+')) return `⇧⌘${key.slice('Shift+'.length)}`;
  return key.startsWith('Alt+') ? `⌥⌘${key.slice('Alt+'.length)}` : `⌘${key}`;
}

/** The top of a menu in a pane of `pane` pixels: under the control that opened it, or
 *  higher if it would not fit there. */
export function menuTop(below: number, menu: number, pane: number, gap = 4): number {
  return Math.max(gap, Math.min(below + gap, pane - menu - gap));
}

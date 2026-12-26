// How Find (IR-230) and Duplicate file (IR-236) join the toolbar. Each has a module of its
// own with one hook, `useFindFeature` and `useDuplicateFeature`. A hook that returns null
// shows nothing at all: a feature stays hidden until it works.

import type { ReactNode } from 'react';
import type { OpenFile } from '../duplicate/copyPort';
import type { DocumentIdentity } from '../../core/documentIdentity';
import type { DocumentCommands, DocumentSnapshot } from '../../editor/documentCommands';

export interface ToolbarHost {
  commands: DocumentCommands;
  /** The document as of this render, or null while there is none to act on. */
  snapshot: DocumentSnapshot | null;
  path: string;
  /** The file behind the text: its bytes as they are now, and a way to save them. */
  file: OpenFile;
  /** Has a screen reader say `message`, without moving the focus. */
  announce(message: string): void;
  /** Undo and Redo, for a menu of a bar that takes the place of their buttons. */
  history: MenuEntry[];
  /** The button that stands for the notice above the toolbar while the pane is low, if there is
   *  one. A bar that takes the place of the row shows it. */
  notice: ReactNode;
  /** Gives the focus back to More, for something that was opened from it. */
  focusMore(): void;
}

export interface MenuEntry {
  label: string;
  /** As people see it on their keyboard; see `shortcut`. */
  shortcut?: string;
  /** Why it does nothing now. Running it says so. */
  refusal?: string | null;
  /** For something that is on or off. */
  checked?: boolean;
  /** For a control that the stylesheet hides in a pane that is low, or low and narrow: shown
   *  only while it is hidden. */
  standIn?: 'low' | 'small';
  /** Runs after the menu has closed, with the focus on its button. Move it if the action has a
   *  better place for it. `document` is the one the menu was opened for. */
  run(document: DocumentIdentity): void;
}

export interface ToolbarFeature {
  /** Controls in the resting row, before More. */
  controls?: ReactNode;
  /** Entries in More. */
  entries?: MenuEntry[];
  /** Takes the place of the resting row for as long as it is there. */
  bar?: ReactNode;
  /** A dialog. It stays while the document reloads or switches, so close it if it should
   *  not outlive the document. */
  dialog?: ReactNode;
}

export type FeatureHook = (host: ToolbarHost) => ToolbarFeature | null;

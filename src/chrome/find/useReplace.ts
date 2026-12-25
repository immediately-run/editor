// The Replace slot of the Find bar. IR-232 fills it.

import type { ReactNode } from 'react';
import type { Finder, FindView } from '../../editor/search/finder';
import type { MenuEntry, ToolbarHost } from '../toolbar/feature';

export interface ReplaceHost extends ToolbarHost {
  finder: Finder;
  /** What Find has found, or `null` while it is closed. `scan` and `current` are what a
   *  replacement needs. */
  find: FindView | null;
}

export interface ReplaceExtension {
  /** Under the Find row. Escape works there as it does in Find. */
  row?: ReactNode;
  /** Entries in Options. */
  entries?: MenuEntry[];
  dialog?: ReactNode;
}

export const useReplace: (host: ReplaceHost) => ReplaceExtension | null = () => null;

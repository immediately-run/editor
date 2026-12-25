// The keys of Find while the text has the focus. They reach no further than the editor:
// everywhere else, Ctrl+F stays the browser's own search.

import { Prec, type Extension } from '@codemirror/state';
import { keymap } from '@codemirror/view';

/** Each says whether it did something. If not, the key means what it means without Find. */
export interface SearchKeys {
  open(): boolean;
  close(): boolean;
}

export const searchKeymap = (keys: () => SearchKeys | null): Extension =>
  Prec.high(
    keymap.of([
      { key: 'Mod-f', run: () => keys()?.open() ?? false },
      {
        key: 'Escape',
        run: (view) => {
          if (!keys()?.close()) return false;
          // As after any Escape in the text: a Tab right after it leaves the editor.
          view.setTabFocusMode(2000);
          return true;
        },
      },
    ]),
  );

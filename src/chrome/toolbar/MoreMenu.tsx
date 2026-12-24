// The menu behind More: under its button, or a sheet at the bottom of a phone. A modal
// `<dialog>` in both, for the browser's focus trap, its Escape key, and the focus it gives
// back to the button.

import { useLayoutEffect, useRef, type RefObject } from 'react';
import { menuTop } from '../../core/toolbar';
import type { MenuEntry } from './feature';

export interface MoreMenuProps {
  /** The button that opened it. It must have the focus. */
  anchor: RefObject<HTMLElement | null>;
  entries: MenuEntry[];
  /** What can be done with the file as a whole. */
  fileEntries: MenuEntry[];
  fileName: string;
  /** The menu is closed by then, and the focus back on `anchor`. */
  onPick: (entry: MenuEntry) => void;
  onClose: () => void;
}

export function MoreMenu({ anchor, entries, fileEntries, fileName, onPick, onClose }: MoreMenuProps) {
  const dialog = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    const element = dialog.current!;
    // A sheet ignores this; see the stylesheet.
    const place = () => {
      const below = anchor.current?.getBoundingClientRect().bottom ?? 0;
      element.style.top = `${menuTop(below, element.offsetHeight, window.innerHeight)}px`;
    };
    element.showModal();
    place();
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('resize', place);
      // Before the element goes away: only a dialog that closes gives the focus back.
      element.close();
    };
  }, [anchor]);

  const list = (items: MenuEntry[]) =>
    items.map((entry) => (
      <li key={entry.label}>
        <button
          type="button"
          onClick={() => {
            dialog.current?.close();
            onPick(entry);
          }}
        >
          <span>{entry.label}</span>
          {entry.shortcut && <kbd>{entry.shortcut}</kbd>}
        </button>
      </li>
    ));

  return (
    <dialog
      ref={dialog}
      className="ed-more"
      aria-label="More"
      onClose={() => !dialog.current?.open && onClose()}
      // The content covers the dialog, so this is a click beside it.
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="ed-more-body">
        <ul>{list(entries)}</ul>
        {fileEntries.length > 0 && (
          <section>
            <h2>
              File <bdi>{fileName}</bdi>
            </h2>
            <ul>{list(fileEntries)}</ul>
          </section>
        )}
        <button type="button" className="ed-more-close" onClick={onClose}>
          Close
        </button>
      </div>
    </dialog>
  );
}

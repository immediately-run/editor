// The menu behind a button like More: under that button, or a sheet at the bottom of a phone. A modal
// `<dialog>` in both, for the browser's focus trap, its Escape key, and the focus it gives
// back to the button.

import { useLayoutEffect, useRef, type RefObject } from 'react';
import { Check } from 'lucide-react';
import { menuTop } from '../../core/toolbar';
import type { MenuEntry } from './feature';

export interface ToolMenuProps {
  /** Its name, that of the button. */
  label: string;
  /** The button that opened it. It must have the focus. */
  anchor: RefObject<HTMLElement | null>;
  entries: MenuEntry[];
  /** What can be done with the file as a whole. */
  file?: { name: string; entries: MenuEntry[] };
  /** The menu is closed by then, and the focus back on `anchor`. */
  onPick: (entry: MenuEntry) => void;
  onClose: () => void;
}

export function ToolMenu({ label, anchor, entries, file, onPick, onClose }: ToolMenuProps) {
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
      <li key={entry.label} className={entry.standIn && `ed-more-${entry.standIn}`}>
        <button
          type="button"
          title={entry.refusal ?? undefined}
          aria-disabled={entry.refusal ? true : undefined}
          aria-pressed={entry.checked}
          onClick={(e) => {
            // The second click of a double click on the button that opened this.
            if (e.detail > 1) return;
            dialog.current?.close();
            onPick(entry);
          }}
        >
          <span>{entry.label}</span>
          {entry.checked && <Check size={16} aria-hidden />}
          {entry.shortcut && <kbd>{entry.shortcut}</kbd>}
        </button>
      </li>
    ));

  return (
    <dialog
      ref={dialog}
      className="ed-more"
      aria-label={label}
      // Nor is it answered by the Enter that opened it, while that is held.
      onKeyDown={(e) => e.key === 'Enter' && e.repeat && e.preventDefault()}
      onClose={() => !dialog.current?.open && onClose()}
      // The content covers the dialog, so this is a click beside it.
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="ed-more-body">
        <ul>{list(entries)}</ul>
        {file && file.entries.length > 0 && (
          <section>
            <h2>
              File <bdi>{file.name}</bdi>
            </h2>
            <ul>{list(file.entries)}</ul>
          </section>
        )}
        <button type="button" className="ed-more-close" onClick={onClose}>
          Close
        </button>
      </div>
    </dialog>
  );
}

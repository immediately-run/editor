// The full text of a notice that is folded into a button; see `useNotice`. The buttons come
// right after the title, so that both are in sight in a pane of 100px.

import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { GitCompare } from 'lucide-react';
import { ConflictDiff, type ConflictDiffProps } from '../ConflictDiff';
import { useModal } from '../useModal';

/** A notice above the toolbar, for a pane that is too low to show it there. */
export interface Notice {
  /** The name of the button that stands for it. */
  label: string;
  icon: ReactNode;
  /** It stops the user from going on. */
  urgent?: boolean;
  title: ReactNode;
  text: string;
  /** The ways out, if there is something to decide. */
  choices?: { label: string; icon: ReactNode; run: () => void }[];
  diff?: ConflictDiffProps;
}

export interface NoticeSheetProps {
  notice: Notice;
  /** It has been closed without a choice, and the focus is back where it was. */
  onClose: () => void;
  /** The sheet is closed and the focus back where it was, but nothing has changed yet. */
  onChosen: () => void;
}

/** A second tap this soon was meant for the button that opened the sheet. Not every browser counts
 *  taps in `detail`. */
const SECOND_TAP_MS = 300;

const scrollTo = (element: Element | null) => element?.scrollIntoView();

export function NoticeSheet({ notice, onClose, onChosen }: NoticeSheetProps) {
  const { urgent, title, text, choices = [], diff } = notice;
  const [showDiff, setShowDiff] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const modal = useModal(dialog, onClose);
  const later = useRef<HTMLButtonElement>(null);
  const [titleId, textId] = [useId(), useId()];

  const openedAt = useRef(0);

  useLayoutEffect(() => {
    openedAt.current = performance.now();
    // Not on a choice, which cannot be undone.
    later.current!.focus({ preventScroll: true });
  }, []);

  return (
    <dialog
      ref={dialog}
      {...modal}
      className="ed-ask ed-ask-notice"
      role={urgent ? 'alertdialog' : undefined}
      aria-labelledby={titleId}
      aria-describedby={textId}
    >
      <h2 id={titleId}>{title}</h2>
      <div className="ed-ask-actions">
        <button type="button" className="btn ghost" ref={later} onClick={() => dialog.current!.close()}>
          Close
        </button>
        {diff && (
          <button type="button" className="btn ghost" onClick={() => setShowDiff((v) => !v)}>
            <GitCompare size={13} /> {showDiff ? 'Hide diff' : 'Show diff'}
          </button>
        )}
        {choices.map(({ label, icon, run }) => (
          <button
            key={label}
            type="button"
            className="btn"
            onClick={(e) => {
              // The second click of a double click on the button that opened this.
              if (e.detail > 1 || performance.now() - openedAt.current < SECOND_TAP_MS) return;
              dialog.current!.close();
              onChosen();
              run();
            }}
          >
            {icon} {label}
          </button>
        ))}
      </div>
      <p id={textId}>{text}</p>
      {diff && showDiff && (
        <div ref={scrollTo}>
          <ConflictDiff {...diff} />
        </div>
      )}
    </dialog>
  );
}

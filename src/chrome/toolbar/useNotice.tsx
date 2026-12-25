// In a low pane, a notice above the toolbar would leave no room for the text. There the
// stylesheet hides it, and shows this button in the row of the toolbar or of the Find bar.

import { useRef, useState, type ReactNode } from 'react';
import type { DocumentIdentity } from '../../core/documentIdentity';
import type { DocumentCommands } from '../../editor/documentCommands';
import { NoticeSheet, type Notice } from './NoticeSheet';
import { ToolButton } from './ToolButton';

export function useNotice(
  notice: Notice | null,
  document: DocumentIdentity | null,
  commands: DocumentCommands,
): { button: ReactNode; sheet: ReactNode } {
  const button = useRef<HTMLButtonElement>(null);
  /** Whether the button had the focus when it was pressed. A pointer leaves that elsewhere. */
  const byKeyboard = useRef(false);
  // The label of the notice that the sheet is open for. Another one closes it, for good; so does
  // another file, because there is no document while that loads.
  const [openFor, setOpenFor] = useState<string | null>(null);
  const open = document !== null && openFor !== null && openFor === notice?.label;
  if (openFor && !open) setOpenFor(null);
  if (!notice || !document) return { button: null, sheet: null };

  const { label, icon, urgent } = notice;
  return {
    button: (
      <div className={urgent ? 'ed-notice ed-notice-urgent' : 'ed-notice'}>
        <ToolButton
          ref={button}
          icon={icon}
          label={label}
          opens="dialog"
          keepsFocus
          expanded={open}
          onPress={() => {
            byKeyboard.current = button.current === window.document.activeElement;
            setOpenFor(label);
          }}
        />
      </div>
    ),
    sheet: open && (
      <NoticeSheet
        notice={notice}
        onClose={() => {
          setOpenFor(null);
          // The pane may have grown meanwhile, and a hidden button does not get the focus back.
          if (byKeyboard.current && button.current?.getClientRects().length === 0) commands.focus(document);
        }}
        onChosen={() => {
          // The button goes away with the notice.
          if (byKeyboard.current) commands.focus(document);
        }}
      />
    ),
  };
}

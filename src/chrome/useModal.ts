import { useLayoutEffect, type KeyboardEvent, type RefObject } from 'react';

/** Keeps a native `<dialog>` open, as a modal one, for as long as it is there. The browser
 *  brings the focus trap and the Escape key, and gives the focus back. Spread the result on it.
 *  `onClose` is called when it is closed without being taken away. */
export function useModal(ref: RefObject<HTMLDialogElement | null>, onClose: () => void) {
  useLayoutEffect(() => {
    const element = ref.current!;
    element.showModal();
    // Before the element goes away: only a dialog that closes gives the focus back.
    return () => element.close();
  }, [ref]);
  return {
    // Enter held down on the button that opened this must not press the ones in here. Nor must
    // it go on to send a form, if a button in here hands the focus to its field.
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === 'Enter' && e.repeat) e.preventDefault();
    },
    onClose: () => {
      // It is told a moment later, when the dialog may be gone or open again.
      if (ref.current && !ref.current.open) onClose();
    },
  };
}

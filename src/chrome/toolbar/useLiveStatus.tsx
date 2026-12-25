import { useCallback, useState, type ReactNode } from 'react';

/** A place for outcomes that a screen reader says when it has time. Render `region` once,
 *  and always: one that appears together with its text may not be read. */
export function useLiveStatus(): { region: ReactNode; announce: (message: string) => void } {
  const [{ message, turn }, setStatus] = useState({ message: '', turn: 0 });
  const announce = useCallback(
    (next: string) => setStatus((last) => ({ message: next, turn: last.turn + 1 })),
    [],
  );
  return {
    announce,
    region: (
      <div role="status" className="ed-visually-hidden">
        {message}
        {/* The same words twice in a row are a change only if something differs. */}
        {turn % 2 === 1 && '\u00a0'}
      </div>
    ),
  };
}

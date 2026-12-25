import { useCallback } from 'react';

/** Sets `data-compact` on the row when its groups do not fit next to each other with their
 *  labels. Measured, because labels differ in length between languages and fonts. */
export function useCompactRow() {
  return useCallback((row: HTMLElement | null) => {
    if (!row) return;
    const fit = () => {
      row.dataset.compact = 'false';
      row.dataset.compact = String(row.scrollWidth > row.clientWidth);
    };
    const observer = new ResizeObserver(fit);
    // The groups as well: they change when a control comes or goes.
    for (const element of [row, ...row.children]) observer.observe(element);
    return () => observer.disconnect();
  }, []);
}

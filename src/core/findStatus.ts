// What Find says about its result (EDITOR_TEXT_EDITING_SPEC §4).

export interface FindStatus {
  status: 'empty' | 'searching' | 'found' | 'unavailable';
  /** How many matches there are, once that is known. */
  count: number | null;
  /** The index of the current match. */
  current: number | null;
  wrapped: 'next' | 'previous' | null;
}

/** Next to the query. */
export function findLabel({ status, count, current }: FindStatus): string {
  if (status === 'empty') return '';
  if (status === 'unavailable') return 'Can’t search here';
  if (count === null) return 'Searching…';
  if (count === 0) return 'No matches';
  const total = count.toLocaleString();
  if (current !== null) return `${(current + 1).toLocaleString()} of ${total}`;
  return count === 1 ? '1 match' : `${total} matches`;
}

/** For a screen reader, once the result has settled. Empty until then. */
export function findSpoken(find: FindStatus): string {
  if (find.status === 'searching') return '';
  if (find.status === 'unavailable') return UNAVAILABLE;
  const label = findLabel(find);
  if (find.current === null || !find.wrapped) return label;
  return `${find.wrapped === 'next' ? 'Back at the top' : 'Back at the end'}: ${label}`;
}

/** Why there is no next or previous match to go to, or `null` if there is. */
export function moveRefusal({ status, count }: FindStatus): string | null {
  if (status === 'empty') return 'Type what to find first';
  if (status === 'unavailable') return UNAVAILABLE;
  return count === 0 ? 'No matches' : null;
}

const UNAVAILABLE = 'This browser can’t search this file';

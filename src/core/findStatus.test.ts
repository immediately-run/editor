import { describe, expect, it } from 'vitest';
import { findLabel, findSpoken, moveRefusal, type FindStatus } from './findStatus';

const found = (count: number, current: number | null, wrapped: FindStatus['wrapped'] = null): FindStatus => ({
  status: 'found',
  count,
  current,
  wrapped,
});
const other = (status: FindStatus['status']): FindStatus => ({ status, count: null, current: null, wrapped: null });

describe('what Find says', () => {
  it.each([
    [found(0, null), 'No matches', 'No matches', 'No matches'],
    [found(1, null), '1 match', '1 match', null],
    [found(7, null), '7 matches', '7 matches', null],
    [found(7, 1), '2 of 7', '2 of 7', null],
    [found(7, 0, 'next'), '1 of 7', 'Back at the top: 1 of 7', null],
    [found(7, 6, 'previous'), '7 of 7', 'Back at the end: 7 of 7', null],
    [other('empty'), '', '', 'Type what to find first'],
    // Not a word until it has settled. A step waits for the result.
    [other('searching'), 'Searching…', '', null],
    [other('unavailable'), 'Can’t search here', 'This browser can’t search this file', 'This browser can’t search this file'],
  ])('%o', (status, label, spoken, refusal) => {
    expect(findLabel(status)).toBe(label);
    expect(findSpoken(status)).toBe(spoken);
    expect(moveRefusal(status)).toBe(refusal);
  });
});

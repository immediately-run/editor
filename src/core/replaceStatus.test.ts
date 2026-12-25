import { describe, expect, it } from 'vitest';
import type { FindStatus } from './findStatus';
import { isStructured, matchCount, replacedLabel, replaceRefusals, replaceVerb, staleReason } from './replaceStatus';

const find = (more: Partial<FindStatus> = {}): FindStatus => ({
  status: 'found',
  count: 3,
  current: 0,
  wrapped: null,
  ...more,
});

describe('why matches cannot be replaced', () => {
  it.each<[string, ReturnType<typeof replaceRefusals>, string | null, string | null]>([
    ['nothing', replaceRefusals('edit', find(), false), null, null],
    ['no current match', replaceRefusals('edit', find({ current: null }), false), 'Go to a match first', null],
    ['the same text', replaceRefusals('edit', find(), true), 'This match already reads like that', null],
    ...(
      [
        ['read-only', replaceRefusals('read-only', find(), false), 'Can’t replace: this file is read-only'],
        ['a conflict', replaceRefusals('conflict', find(), false), 'Can’t replace until you choose a version of this file'],
        ['an unfinished search', replaceRefusals('edit', find({ status: 'searching', count: null }), false), 'Still searching'],
        ['no query', replaceRefusals('edit', find({ status: 'empty', count: null }), false), 'Type what to find first'],
        ['no matches', replaceRefusals('edit', find({ count: 0, current: null }), false), 'No matches'],
      ] as const
    ).map(([name, refusals, why]): [string, typeof refusals, string, string] => [name, refusals, why, why]),
  ])('%s', (_, refusals, one, all) => {
    expect(refusals).toEqual({ one, all });
  });
});

describe('the words', () => {
  it('replacing with nothing is deleting', () => {
    expect(replaceVerb('')).toEqual({ now: 'Delete', done: 'Deleted' });
    expect(replaceVerb(' ')).toEqual({ now: 'Replace', done: 'Replaced' });
    expect(replacedLabel('', 1, true)).toBe('Deleted 1 match. No more to delete.');
    expect(replacedLabel('x', 1234, false)).toBe(`Replaced ${(1234).toLocaleString()} matches.`);
    expect(matchCount(1)).toBe('1 match');
  });

  it('an open confirmation says why it is off', () => {
    expect(staleReason('edit')).toMatch(/^The text changed/);
    expect(staleReason('read-only')).toMatch(/^This file is read-only now/);
    expect(staleReason('conflict')).toMatch(/choose a version first/);
  });
});

it('knows files whose text has keys in it', () => {
  for (const path of ['/locales/fr.json', '/a/FR.JSON', '/messages.po', '/en.yml', '/app.de.arb']) {
    expect(isStructured(path), path).toBe(true);
  }
  for (const path of ['/post.md', '/json', '/a.json/readme', '/notes.txt', '/page.mdx', '/a.constructor']) {
    expect(isStructured(path), path).toBe(false);
  }
});

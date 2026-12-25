// What Replace says about itself (EDITOR_TEXT_EDITING_SPEC §4).

import type { DocumentAccess } from './documentIdentity';
import { moveRefusal, type FindStatus } from './findStatus';
import { accessRefusal } from './toolbar';

/** Replacing with nothing is deleting, and every control says so. */
export const replaceVerb = (replacement: string) =>
  replacement === '' ? { now: 'Delete', done: 'Deleted' } : { now: 'Replace', done: 'Replaced' };

/** What the control for the current match is called. */
export const replaceOneLabel = (replacement: string): string =>
  replacement === '' ? 'Delete match' : 'Replace';

export const matchCount = (count: number): string =>
  count === 1 ? '1 match' : `${count.toLocaleString()} matches`;

export interface ReplaceRefusals {
  one: string | null;
  all: string | null;
}

/** Why matches cannot be replaced now, or `null` if they can. `same`: the current match already
 *  reads like the replacement. */
export function replaceRefusals(access: DocumentAccess, find: FindStatus, same: boolean): ReplaceRefusals {
  const all =
    accessRefusal('replace', access) ?? moveRefusal(find) ?? (find.count === null ? 'Still searching' : null);
  const one = find.current === null ? 'Go to a match first' : same ? 'This match already reads like that' : null;
  return { one: all ?? one, all };
}

/** `last`: after a single one, none of the matches that were there is left to replace. */
export function replacedLabel(replacement: string, count: number, last: boolean): string {
  const { now, done } = replaceVerb(replacement);
  return `${done} ${matchCount(count)}.${last ? ` No more to ${now.toLowerCase()}.` : ''}`;
}

/** Why an open confirmation is off. */
export function staleReason(access: DocumentAccess): string {
  switch (access) {
    case 'read-only':
      return 'This file is read-only now. Nothing was replaced.';
    case 'conflict':
      return 'This file also changed elsewhere. Nothing was replaced. Close this and choose a version first.';
    case 'unavailable':
    case 'edit':
      return 'The text changed in the meantime. Nothing was replaced. Close this to count again.';
  }
}

const STRUCTURED = new Set(
  'arb csv ftl ini json json5 jsonc po pot properties resx strings toml xlf xliff xml yaml yml'.split(' '),
);

/** Whether the text has names in it that a program looks up, as a translation file does. */
export const isStructured = (path: string): boolean =>
  STRUCTURED.has(/\.([^./]+)$/.exec(path)?.[1].toLowerCase() ?? '');

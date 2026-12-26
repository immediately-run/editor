// Duplicating a file, as states (EDITOR_TEXT_EDITING_SPEC §5). Pure: `useDuplicate` performs
// what a state asks for, and the dialog shows it.
//
// The rule it is built around: a lost reply is not a failure. The host may have made the
// file, so from the moment a request leaves until an answer arrives there is one operation
// with one id, nothing can start another, and only the host's own answer to that id counts as
// proof. A file with the right name proves nothing: anyone could have made it.

import { enteredName, suggestCopyName } from './copyName';

/** The text that would be copied. */
export interface CopySource {
  path: string;
  /** Changes whenever the file, its mount or its text does. */
  token: string;
}

export interface CreateRequest {
  operationId: string;
  /** One filename. The host puts it in the folder of the source. */
  name: string;
  /** The {@link CopySource.token} the user saw. The caller captures the text for it before
   *  its first `await`, and the host refuses with `stale` if it is no longer current. */
  sourceToken: string;
}

export interface CreatedCopy {
  operationId: string;
  path: string;
  /** What the host calls this one file. A later file with the same path has another. */
  entry: string;
}

/** The host decided against it, and nothing was created. */
export interface Refusal {
  reason: 'exists' | 'invalid-name' | 'limit' | 'denied' | 'unsupported' | 'stale' | 'failed';
  /** The host's own words, if it has any. */
  message?: string;
  /** For `limit`, with its unit: "5 MB". */
  limit?: string;
}

export type CreateResult =
  | ({ status: 'created' } & CreatedCopy)
  | ({ status: 'refused' } & Refusal)
  /** It cannot be said whether the file was created. */
  | { status: 'unknown' };

export type OpenResult =
  | { status: 'opened' }
  /** The open file was edited or replaced meanwhile. Opening can be tried again. */
  | { status: 'source-changed' }
  /** The copy is no longer there, or another file has its path. */
  | { status: 'target-changed' }
  | { status: 'failed'; message?: string }
  /** The host did not answer. It may have switched to the copy, or may still do so. */
  | { status: 'unknown' };

export interface OpenRequest {
  copy: CreatedCopy;
  /** The {@link CopySource.token} of the file the user was told they are leaving, with the
   *  edits made since the copy. The host answers `source-changed` if it is no longer current. */
  sourceToken: string;
}

/** What the dialog needs from the host. A rejection counts as a lost reply. */
export interface CopyPort {
  create(request: CreateRequest): Promise<CreateResult>;
  /** What became of an operation. Must never start or repeat one. `refused` means that the
   *  operation was refused: answer `unknown` if it cannot be looked up. */
  reconcile(operationId: string): Promise<CreateResult>;
  /** Save the open file, then show the copy. After `signal` aborts it must not switch files. */
  open(request: OpenRequest, signal: AbortSignal): Promise<OpenResult>;
}

export type DuplicateStep =
  | { at: 'naming'; refusal: Refusal | null }
  | { at: 'creating'; operationId: string; path: string }
  | { at: 'unknown'; operationId: string; path: string; checking: boolean }
  | { at: 'created'; copy: CreatedCopy; opening: boolean; notOpened: Exclude<OpenResult, { status: 'opened' }> | null }
  | { at: 'opened' };

export interface DuplicateState {
  /** The text in the name field. Only the user and an accepted suggestion change it. */
  name: string;
  /** The token of the source the user has agreed to copy, or null if they must look again. */
  reviewed: string | null;
  /** Names known to be in the folder. For suggestions only: the host decides. */
  taken: readonly string[];
  /** The path of the file that the last request was to copy. The host opens a copy only from
   *  there. */
  from: string | null;
  step: DuplicateStep;
}

export type DuplicateAction =
  | { type: 'name'; name: string }
  | { type: 'reviewed'; token: string }
  | { type: 'submit'; operationId: string; from: string; path: string }
  | { type: 'answer'; operationId: string; result: CreateResult }
  /** No answer to the request, in time or at all. */
  | { type: 'lost'; operationId: string }
  | { type: 'check' }
  /** The host could not say what became of the operation. */
  | { type: 'unproven'; operationId: string }
  | { type: 'open' }
  | { type: 'open-answer'; result: OpenResult };

export function startDuplicate(source: CopySource, name: string, siblings: readonly string[]): DuplicateState {
  const taken = [...siblings, name];
  const step: DuplicateStep = { at: 'naming', refusal: null };
  return { name: suggestCopyName(name, taken), reviewed: source.token, taken, from: null, step };
}

/** The operation whose fate is open, or null. */
const pending = (step: DuplicateStep): string | null =>
  step.at === 'creating' || step.at === 'unknown' ? step.operationId : null;

/** The same object when the action does not apply, so a caller can tell that nothing began. */
export function duplicateReducer(state: DuplicateState, action: DuplicateAction): DuplicateState {
  const { step } = state;
  const to = (next: DuplicateStep): DuplicateState => ({ ...state, step: next });
  switch (action.type) {
    case 'name':
      return step.at === 'naming' ? { ...state, name: action.name, step: { at: 'naming', refusal: null } } : state;
    case 'reviewed':
      return step.at === 'naming' ? { ...state, reviewed: action.token, step: { at: 'naming', refusal: null } } : state;
    case 'submit':
      return step.at === 'naming'
        ? { ...state, from: action.from, step: { at: 'creating', operationId: action.operationId, path: action.path } }
        : state;
    case 'answer':
      return pending(step) === action.operationId ? answered(state, action.operationId, action.result) : state;
    case 'lost':
      return step.at === 'creating' && step.operationId === action.operationId
        ? to({ at: 'unknown', operationId: step.operationId, path: step.path, checking: true })
        : state;
    case 'check':
      return step.at === 'unknown' && !step.checking ? to({ ...step, checking: true }) : state;
    case 'unproven':
      return step.at === 'unknown' && step.operationId === action.operationId ? to({ ...step, checking: false }) : state;
    case 'open':
      return step.at === 'created' && !step.opening && step.notOpened?.status !== 'target-changed'
        ? to({ ...step, opening: true, notOpened: null })
        : state;
    case 'open-answer':
      if (step.at !== 'created' || !step.opening) return state;
      return action.result.status === 'opened'
        ? to({ at: 'opened' })
        : to({ ...step, opening: false, notOpened: action.result });
  }
}

/** Whether `result` settles `operationId`. A success for another operation, or one that does
 *  not name the file, proves nothing. */
export function settles(operationId: string, result: CreateResult): boolean {
  if (result.status === 'created') return result.operationId === operationId && !!result.path && !!result.entry;
  return result.status === 'refused';
}

function answered(state: DuplicateState, operationId: string, result: CreateResult): DuplicateState {
  if (!settles(operationId, result)) return state;
  if (result.status === 'created') {
    const { path, entry } = result;
    return { ...state, step: { at: 'created', copy: { operationId, path, entry }, opening: false, notOpened: null } };
  }
  if (result.status === 'unknown') return state;
  const { reason, message, limit } = result;
  return {
    ...state,
    reviewed: reason === 'stale' ? null : state.reviewed,
    taken: reason === 'exists' ? [...state.taken, enteredName(state.name)] : state.taken,
    step: { at: 'naming', refusal: { reason, message, limit } },
  };
}

// Performs what the duplicate flow asks for (`src/core/duplicate.ts`): each transition that
// begins something begins it here once, and what comes back goes in as an action.

import { useCallback, useEffect, useRef, useState } from 'react';
import { baseName } from '../../core/baseName';
import { enteredName, nameProblem, siblingPath } from '../../core/copyName';
import {
  duplicateReducer,
  settles,
  startDuplicate,
  type CopyPort,
  type CopySource,
  type CreateResult,
  type DuplicateAction,
  type OpenResult,
} from '../../core/duplicate';

/** How long an answer may take before the dialog says that it does not know. */
export const ANSWER_TIMEOUT_MS = 15_000;

/** Asks now. A port that throws, like one that never answers, rejects. */
const inTime = <T>(ask: () => Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('no answer')), ANSWER_TIMEOUT_MS);
  });
  const answer = (async () => ask())();
  return Promise.race([answer, late]).finally(() => clearTimeout(timer));
};

export function useDuplicate(source: CopySource, siblings: readonly string[], port: CopyPort) {
  const [state, setState] = useState(() => startDuplicate(source, baseName(source.path), siblings));
  // The state as of now. Two clicks can arrive before React renders between them.
  const latest = useRef(state);
  const closed = useRef(false);
  const opening = useRef<AbortController | null>(null);

  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
      opening.current?.abort();
    };
  }, []);

  /** Whether the action applied. */
  const dispatch = useCallback((action: DuplicateAction): boolean => {
    const next = duplicateReducer(latest.current, action);
    if (closed.current || next === latest.current) return false;
    latest.current = next;
    setState(next);
    return true;
  }, []);

  /** Asks the host about an operation. Its answer counts however late it is; `unsettled`
   *  runs when none that proves anything came in time. */
  const settle = (operationId: string, ask: () => Promise<CreateResult>, unsettled: () => void) => {
    inTime(async () => {
      const result = await ask();
      if (!settles(operationId, result)) throw new Error('proves nothing');
      dispatch({ type: 'answer', operationId, result });
    }).catch(unsettled);
  };

  const reconcile = (operationId: string) =>
    settle(
      operationId,
      () => port.reconcile(operationId),
      () => dispatch({ type: 'unproven', operationId }),
    );

  const submit = () => {
    const { name: text, reviewed } = latest.current;
    const name = enteredName(text);
    if (nameProblem(name) !== null || reviewed !== source.token) return;
    const operationId = crypto.randomUUID();
    if (!dispatch({ type: 'submit', operationId, from: source.path, path: siblingPath(source.path, name) })) return;
    settle(
      operationId,
      () => port.create({ operationId, name, sourceToken: source.token }),
      () => dispatch({ type: 'lost', operationId }) && reconcile(operationId),
    );
  };

  const check = () => {
    const { step } = latest.current;
    if (step.at === 'unknown' && dispatch({ type: 'check' })) reconcile(step.operationId);
  };

  const open = async () => {
    const { step } = latest.current;
    if (step.at !== 'created' || !dispatch({ type: 'open' })) return;
    const abort = new AbortController();
    opening.current = abort;
    const result = await inTime(async () => {
      const answer = await port.open({ copy: step.copy, sourceToken: source.token }, abort.signal);
      if (!answer.status) throw new Error('no answer');
      return answer;
    }).catch((): OpenResult => {
      abort.abort();
      return { status: 'unknown' };
    });
    dispatch({ type: 'open-answer', result });
  };

  return {
    state,
    submit,
    check,
    open,
    rename: (name: string) => void dispatch({ type: 'name', name }),
    review: () => void dispatch({ type: 'reviewed', token: source.token }),
  };
}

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

  const reconcile = async (operationId: string) => {
    const result = await inTime(() => port.reconcile(operationId)).catch((): CreateResult => ({ status: 'unknown' }));
    if (settles(operationId, result)) dispatch({ type: 'answer', operationId, result });
    else dispatch({ type: 'unproven', operationId });
  };

  const submit = () => {
    const { name: text, reviewed } = latest.current;
    const name = enteredName(text);
    if (nameProblem(name) !== null || reviewed !== source.token) return;
    const operationId = crypto.randomUUID();
    if (!dispatch({ type: 'submit', operationId, path: siblingPath(source.path, name) })) return;
    const lost = () => {
      if (dispatch({ type: 'lost', operationId })) void reconcile(operationId);
    };
    inTime(async () => {
      const result = await port.create({ operationId, name, sourceToken: source.token });
      // Also when it comes after the time ran out: it is still the host's answer.
      if (settles(operationId, result)) dispatch({ type: 'answer', operationId, result });
      else lost();
    }).catch(lost);
  };

  const check = () => {
    const { step } = latest.current;
    if (step.at === 'unknown' && dispatch({ type: 'check' })) void reconcile(step.operationId);
  };

  const open = async () => {
    const { step } = latest.current;
    if (step.at !== 'created' || !dispatch({ type: 'open' })) return;
    const abort = new AbortController();
    opening.current = abort;
    const result = await inTime(() => port.open(step.copy, abort.signal)).catch((): OpenResult => {
      abort.abort();
      return { status: 'failed' };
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

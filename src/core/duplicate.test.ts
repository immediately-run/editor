import { describe, expect, it } from 'vitest';
import {
  duplicateReducer,
  startDuplicate,
  type CreateResult,
  type DuplicateAction,
  type DuplicateState,
} from './duplicate';

const source = { path: '/locales/en.json', token: 't1' };
const start = () => startDuplicate(source, 'en.json', ['en.json', 'en copy.json']);
const run = (...actions: DuplicateAction[]): DuplicateState => actions.reduce(duplicateReducer, start());

const submit: DuplicateAction = { type: 'submit', operationId: 'op1', path: 'locales/fr.json' };
const lost: DuplicateAction = { type: 'lost', operationId: 'op1' };
const answer = (result: CreateResult, operationId = 'op1'): DuplicateAction => ({ type: 'answer', operationId, result });
const made = { operationId: 'op1', path: '/locales/fr.json', entry: 'e1' };
const created = answer({ status: 'created', ...made });

it('starts with a free name', () => {
  expect(start().name).toBe('en copy 2.json');
});

describe('one operation', () => {
  const creating = run(submit);
  const unknown = run(submit, lost);

  it.each([
    ['creating', creating],
    ['unknown', unknown],
    ['created', run(submit, created)],
  ])('is the only one: %s ignores a second submit, a new name and a review', (_, state) => {
    const others: DuplicateAction[] = [
      { ...submit, operationId: 'op2' } as DuplicateAction,
      { type: 'name', name: 'x' },
      { type: 'reviewed', token: 't2' },
    ];
    for (const action of others) expect(duplicateReducer(state, action)).toBe(state);
  });

  it('keeps its id from the request to the proof', () => {
    expect(unknown.step).toEqual({ at: 'unknown', operationId: 'op1', path: 'locales/fr.json', checking: true });
    expect(duplicateReducer(unknown, created).step).toMatchObject({ at: 'created', copy: made });
  });

  it('is not settled by an answer about another one, or one that proves nothing', () => {
    const useless: DuplicateAction[] = [
      answer({ status: 'created', ...made }, 'op2'),
      answer({ status: 'created', ...made, operationId: 'op2' }),
      answer({ status: 'created', ...made, entry: '' }),
      answer({ status: 'created', ...made, path: '' }),
      answer({ status: 'unknown' }),
      { type: 'lost', operationId: 'op2' },
      { type: 'unproven', operationId: 'op2' },
    ];
    for (const state of [creating, unknown]) {
      for (const action of useless) expect(duplicateReducer(state, action)).toBe(state);
    }
  });

  it('can be asked about again, one question at a time', () => {
    expect(duplicateReducer(unknown, { type: 'check' })).toBe(unknown);
    const unproven = duplicateReducer(unknown, { type: 'unproven', operationId: 'op1' });
    expect(unproven.step).toMatchObject({ at: 'unknown', checking: false });
    expect(duplicateReducer(unproven, { type: 'check' })).toEqual(unknown);
  });

  it('ignores what arrives when it is over', () => {
    const done = run(submit, created);
    expect(duplicateReducer(done, lost)).toBe(done);
    expect(duplicateReducer(done, created)).toBe(done);
  });
});

describe('a refusal', () => {
  it('goes back to the name as it was typed', () => {
    const state = run({ type: 'name', name: 'fr.json' }, submit, answer({ status: 'refused', reason: 'denied', message: 'No.' }));
    expect(state.name).toBe('fr.json');
    expect(state.step).toEqual({ at: 'naming', refusal: { reason: 'denied', message: 'No.' } });
    expect(duplicateReducer(state, { type: 'name', name: 'de.json' }).step).toEqual({ at: 'naming', refusal: null });
  });

  it('remembers a name that is taken, and no other', () => {
    const typed: DuplicateAction = { type: 'name', name: ' fr.json ' };
    expect(run(typed, submit, answer({ status: 'refused', reason: 'exists' })).taken).toContain('fr.json');
    expect(run(typed, submit, answer({ status: 'refused', reason: 'failed' })).taken).not.toContain('fr.json');
  });

  it('for an old source asks for a new look', () => {
    const state = run(submit, answer({ status: 'refused', reason: 'stale' }));
    expect(state.reviewed).toBeNull();
    expect(duplicateReducer(state, { type: 'reviewed', token: 't2' }).reviewed).toBe('t2');
  });
});

describe('opening', () => {
  const open: DuplicateAction = { type: 'open' };

  it('is one attempt at a time, and only of a copy that was made', () => {
    for (const state of [start(), run(submit), run(submit, lost)]) expect(duplicateReducer(state, open)).toBe(state);
    const opening = run(submit, created, open);
    expect(opening.step).toMatchObject({ at: 'created', opening: true });
    expect(duplicateReducer(opening, open)).toBe(opening);
  });

  it('ends only when the host says so, and can be tried again unless the copy is gone', () => {
    const after = (status: 'source-changed' | 'target-changed' | 'failed') =>
      run(submit, created, open, { type: 'open-answer', result: { status } });
    expect(duplicateReducer(after('source-changed'), open).step).toMatchObject({ opening: true, notOpened: null });
    expect(duplicateReducer(after('failed'), open).step).toMatchObject({ opening: true });
    const gone = after('target-changed');
    expect(duplicateReducer(gone, open)).toBe(gone);
    expect(run(submit, created, open, { type: 'open-answer', result: { status: 'opened' } }).step).toEqual({ at: 'opened' });
  });
});

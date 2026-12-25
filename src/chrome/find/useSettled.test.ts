import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useSettled } from './useSettled';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('shows an unsettled text only once it has lasted, and a settled one at once', () => {
  const hook = renderHook(([text, settled]: [string, boolean]) => useSettled(text, settled), {
    initialProps: ['1 of 3', true],
  });
  const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  hook.rerender(['Searching…', false]);
  expect(hook.result.current).toBe('1 of 3');
  pass(149);
  expect(hook.result.current).toBe('1 of 3');
  pass(1);
  expect(hook.result.current).toBe('Searching…');
  hook.rerender(['2 matches', true]);
  expect(hook.result.current).toBe('2 matches');
  hook.rerender(['Searching…', false]);
  expect(hook.result.current).toBe('2 matches');
});

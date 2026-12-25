import { useEffect, useState } from 'react';

/** Below this, showing that something is being worked on is only a flash. */
const FLASH_MS = 150;

/** `text`, or the last settled one while an unsettled one is very young. */
export function useSettled(text: string, settled: boolean): string {
  const [last, setLast] = useState(settled ? text : '');
  if (settled && last !== text) setLast(text);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (settled) return;
    const timer = setTimeout(() => setSlow(true), FLASH_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [settled]);
  return settled || slow ? text : last;
}

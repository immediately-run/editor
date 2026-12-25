import { describe, expect, it, vi } from 'vitest';
import { WriteQueue } from './writeQueue';

/** Writes that settle when the test says so. */
function controlled() {
  const started: Array<{ name: string; ok: () => void; fail: (m: string) => void }> = [];
  const write = (name: string) => () =>
    new Promise<void>((resolve, reject) =>
      started.push({ name, ok: resolve, fail: (m) => reject(new Error(m)) }),
    );
  return { started, write, names: () => started.map((w) => w.name) };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('WriteQueue', () => {
  it('starts at once when nothing is open', () => {
    const { write, names } = controlled();
    const q = new WriteQueue();
    void q.write('/a', write('1'));
    expect(names()).toEqual(['1']);
    expect(q.isOpen('/a')).toBe(true);
    expect(q.isOpen('/b')).toBe(false);
  });

  it('never overlaps two writes to one file, and only the newest one waits', async () => {
    const { started, write, names } = controlled();
    const q = new WriteQueue();
    const [a, b, c] = ['1', '2', '3'].map((n) => q.write('/a', write(n)));
    expect(names()).toEqual(['1']);
    expect(await b).toEqual({ status: 'superseded' });
    started[0].ok();
    expect(await a).toEqual({ status: 'written' });
    expect(names()).toEqual(['1', '3']);
    expect(q.isOpen('/a')).toBe(true);
    started[1].ok();
    expect(await c).toEqual({ status: 'written' });
    expect(q.isOpen('/a')).toBe(false);
  });

  it('files do not wait for each other', () => {
    const { write, names } = controlled();
    const q = new WriteQueue();
    void q.write('/a', write('a'));
    void q.write('/b', write('b'));
    expect(names()).toEqual(['a', 'b']);
  });

  it('reports a failure and carries on with the next write', async () => {
    const { started, write, names } = controlled();
    const q = new WriteQueue();
    const first = q.write('/a', write('1'));
    const second = q.write('/a', write('2'));
    started[0].fail('EROFS');
    expect(await first).toEqual({ status: 'failed', message: 'EROFS' });
    expect(names()).toEqual(['1', '2']);
    started[1].ok();
    expect(await second).toEqual({ status: 'written' });
  });

  it('a write that throws before it starts is a failure too', async () => {
    const q = new WriteQueue();
    const outcome = await q.write('/a', () => {
      throw new Error('not encodable');
    });
    expect(outcome).toEqual({ status: 'failed', message: 'not encodable' });
    expect(q.isOpen('/a')).toBe(false);
  });

  it('idle waits for the waiting write as well', async () => {
    const { started, write } = controlled();
    const q = new WriteQueue();
    await q.idle('/a');
    void q.write('/a', write('1'));
    void q.write('/a', write('2'));
    const idle = vi.fn();
    void q.idle('/a').then(idle);
    started[0].ok();
    await tick();
    expect(idle).not.toHaveBeenCalled();
    started[1].ok();
    await tick();
    expect(idle).toHaveBeenCalled();
  });
});

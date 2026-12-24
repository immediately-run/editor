// IR-227 — what a save reports, when each write settles only when the test says so, and
// which bytes reach the file. The real codec runs here: only the sandbox fs is a fake.
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface Mount {
  id: string;
  type: string;
  path: string;
  mode: 'ro' | 'rw';
}
interface OpenWrite {
  path: string;
  text: string;
  ok: () => void;
  fail: (message: string) => void;
}

const host = vi.hoisted(() => ({
  mounts: [] as Mount[],
  files: new Map<string, Uint8Array>(),
  /** Every write the editor started, in order. */
  writes: [] as OpenWrite[],
  listeners: new Set<(c: { paths: string[]; epoch: number }) => void>(),
}));

vi.mock('@immediately-run/sdk', () => ({
  useMounts: () => host.mounts,
  getMounts: () => host.mounts,
  getAppMountPath: () => '/app',
  onFsChange: (l: (c: { paths: string[]; epoch: number }) => void) => {
    host.listeners.add(l);
    return () => host.listeners.delete(l);
  },
}));
vi.mock('@immediately-run/sdk/fs', () => {
  const need = (path: string) => {
    const data = host.files.get(path);
    if (!data) throw new Error('ENOENT');
    return data;
  };
  const promises = {
    readFile: async (path: string) => need(path),
    stat: async (path: string) => void need(path),
    writeFile: (path: string, data: Uint8Array) =>
      new Promise<void>((resolve, reject) =>
        host.writes.push({
          path,
          text: raw(data),
          ok: () => {
            host.files.set(path, data);
            resolve();
          },
          fail: (message) => reject(new Error(message)),
        }),
      ),
  };
  return { fsAvailable: () => true, sandboxFs: () => ({ promises }) };
});

import { SAVE_TIMEOUT_MS, useFileBuffer, type SaveResult } from './useFileBuffer';

const bytes = (text: string) => new TextEncoder().encode(text);
const raw = (data: Uint8Array) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(data);
const onDisk = (path: string) => raw(host.files.get(path)!);

const tree = (id = 'one', path = '/wt', mode: 'ro' | 'rw' = 'rw'): Mount => ({
  id,
  type: 'worktree',
  path,
  mode,
});
const wait = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const DEBOUNCE = 150;

async function open(path: string | null = '/a.md') {
  const h = renderHook(({ file }: { file: string | null }) => useFileBuffer(file), {
    initialProps: { file: path },
  });
  await wait();
  return {
    get now() {
      return h.result.current;
    },
    type: (text: string) => act(() => h.result.current.setText(text)),
    show: async (file: string | null, mounts = host.mounts) => {
      host.mounts = mounts;
      h.rerender({ file });
      await wait();
    },
    /** Start a save; `result` is undefined until it reports. */
    save: async () => {
      const call: { result?: SaveResult } = {};
      await act(async () => {
        void h.result.current.save().then((r) => (call.result = r));
      });
      return call;
    },
    unmount: h.unmount,
  };
}
const settle = (index: number, how: 'ok' | string = 'ok') =>
  act(async () => {
    if (how === 'ok') host.writes[index].ok();
    else host.writes[index].fail(how);
    await vi.advanceTimersByTimeAsync(0);
  });
const written = () => host.writes.map((w) => w.text);
const externalWrite = async (path: string, data: Uint8Array | null) => {
  if (data) host.files.set(`/wt${path}`, data);
  else host.files.delete(`/wt${path}`);
  act(() => host.listeners.forEach((l) => l({ paths: [path], epoch: 1 })));
  await wait();
};
const notText = new Uint8Array([0xff, 0xfe, 0x61, 0x00]);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  host.mounts = [tree()];
  host.files = new Map([
    ['/wt/a.md', bytes('A0')],
    ['/wt/b.md', bytes('B0')],
  ]);
  host.writes.length = 0;
  host.listeners.clear();
  return () => vi.useRealTimers();
});

describe('save', () => {
  it('writes at once and reports only when the write has landed', async () => {
    const e = await open();
    e.type('A1');
    const token = e.now.snapshot()!.token;
    const call = await e.save();
    expect(written()).toEqual(['A1']);
    await wait(DEBOUNCE);
    expect(call.result).toBeUndefined();
    await settle(0);
    expect(call.result).toEqual({ status: 'saved', token });
    // The debounced write of the same text was replaced, not doubled.
    expect(written()).toEqual(['A1']);
  });

  it('has nothing to do for text that is on disk', async () => {
    const e = await open();
    expect((await e.save()).result?.status).toBe('saved');
    expect(written()).toEqual([]);
  });

  it('waits for the open write of the same text', async () => {
    const e = await open();
    e.type('A1');
    await wait(DEBOUNCE);
    const calls = [await e.save(), await e.save()];
    expect(written()).toEqual(['A1']);
    await settle(0);
    expect(calls.map((c) => c.result?.status)).toEqual(['saved', 'saved']);
  });

  it('waits its turn behind an older write, and the success of that one is not its own', async () => {
    const e = await open();
    e.type('A1');
    await wait(DEBOUNCE);
    e.type('A2');
    const call = await e.save();
    expect(written()).toEqual(['A1']);
    await settle(0);
    expect(call.result).toBeUndefined();
    expect(written()).toEqual(['A1', 'A2']);
    await settle(1);
    expect(call.result?.status).toBe('saved');
    expect(onDisk('/wt/a.md')).toBe('A2');
  });

  it('is not confused by the failure of an older write', async () => {
    const e = await open();
    e.type('A1');
    await wait(DEBOUNCE);
    e.type('A2');
    const call = await e.save();
    await settle(0, 'EIO');
    expect(call.result).toBeUndefined();
    await settle(1);
    expect(call.result?.status).toBe('saved');
    expect(e.now.saveError).toBeNull();
  });

  it.each(['ok', 'EIO'])('is stale if the text was edited while it waited (%s)', async (how) => {
    const e = await open();
    e.type('A1');
    const call = await e.save();
    e.type('A2');
    await settle(0, how);
    expect(call.result).toEqual({ status: 'stale' });
    // The later edit is saved as usual.
    await wait(DEBOUNCE);
    await settle(1);
    expect(onDisk('/wt/a.md')).toBe('A2');
    expect(e.now.saveError).toBeNull();
  });

  it('is stale if the text was edited and typed back', async () => {
    const e = await open();
    e.type('A1');
    const call = await e.save();
    e.type('A2');
    e.type('A1');
    await settle(0);
    expect(call.result).toEqual({ status: 'stale' });
  });

  it('reports a failure, and tries again when asked again', async () => {
    const e = await open();
    e.type('A1');
    const first = await e.save();
    await settle(0, 'ENOSPC');
    expect(first.result).toEqual({ status: 'failed', message: 'ENOSPC' });
    expect(e.now.saveError).toBe('ENOSPC');
    expect(e.now.buffer?.buffer).toBe('A1');

    const second = await e.save();
    await settle(1);
    expect(second.result?.status).toBe('saved');
    expect(e.now.saveError).toBeNull();
  });

  it('gives up waiting, says so, and takes the late answer', async () => {
    const e = await open();
    e.type('A1');
    const call = await e.save();
    await wait(SAVE_TIMEOUT_MS);
    expect(call.result).toEqual({ status: 'timed-out' });
    expect(e.now.saveError).toMatch(/not answered/);
    await settle(0);
    expect(e.now.saveError).toBeNull();
    expect(e.now.buffer?.baseline).toBe('A1');
  });

  it('refuses while a conflict is open, the file is gone or the tree is read-only', async () => {
    const e = await open();
    e.type('mine');
    await externalWrite('/a.md', bytes('theirs'));
    expect((await e.save()).result).toMatchObject({ status: 'failed', message: /changed on disk/ });
    await externalWrite('/a.md', null);
    expect((await e.save()).result).toMatchObject({ status: 'failed', message: /removed/ });

    host.files.set('/wt/a.md', bytes('A0'));
    const r = await open();
    r.type('A1');
    await r.show('/a.md', [tree('one', '/wt', 'ro')]);
    expect((await r.save()).result).toMatchObject({ status: 'failed', message: /read-only/ });
    expect(written()).toEqual([]);
  });

  it('does not take an older write for its own when the text was typed back', async () => {
    const e = await open();
    e.type('A1');
    await wait(DEBOUNCE);
    e.type('A0');
    const call = await e.save();
    await settle(0);
    expect(call.result).toBeUndefined();
    await settle(1);
    expect(call.result?.status).toBe('saved');
    expect(onDisk('/wt/a.md')).toBe('A0');
  });
});

it('text typed back while its newer version was being saved is saved again by itself', async () => {
  const e = await open();
  e.type('A1');
  await wait(DEBOUNCE);
  e.type('A0');
  await wait(DEBOUNCE);
  await settle(0);
  await wait(DEBOUNCE);
  expect(written()).toEqual(['A1', 'A0']);
});

it('text typed back after a write landed under a newer edit is saved', async () => {
  const e = await open();
  e.type('A1');
  await wait(DEBOUNCE);
  e.type('A2');
  await settle(0);
  e.type('A0');
  const call = await e.save();
  expect(call.result).toBeUndefined();
  await settle(1);
  expect(call.result?.status).toBe('saved');
  expect(onDisk('/wt/a.md')).toBe('A0');
});

describe('a write whose result cannot be relied on', () => {
  /** The write reaches the file, but the editor is told that it failed. */
  const landsButFails = async (index: number) => {
    host.files.set(host.writes[index].path, bytes(host.writes[index].text));
    await settle(index, 'timed out');
  };

  it('a save of the text from before it writes that text', async () => {
    const e = await open();
    e.type('A1');
    await wait(DEBOUNCE);
    await landsButFails(0);
    e.type('A0');
    const call = await e.save();
    expect(call.result).toBeUndefined();
    await settle(1);
    expect(call.result?.status).toBe('saved');
    expect(onDisk('/wt/a.md')).toBe('A0');
    // From here on the file is known again.
    expect((await e.save()).result?.status).toBe('saved');
    expect(written()).toEqual(['A1', 'A0']);
  });

  it.each(['fails', 'fails but lands'])(
    'text typed back after it is saved by itself, which clears the error (%s)',
    async (how) => {
      const e = await open();
      e.type('A1');
      await wait(DEBOUNCE);
      await (how === 'fails' ? settle(0, 'ENOSPC') : landsButFails(0));
      e.type('A0');
      await wait(DEBOUNCE);
      await settle(1);
      expect(onDisk('/wt/a.md')).toBe('A0');
      expect(e.now.saveError).toBeNull();
    },
  );

  it('undoing an edit that was refused clears the error', async () => {
    host.files.set('/wt/a.md', bytes('a\r\n\r\nb\n\nc\n'));
    const e = await open();
    e.type('A\n+\n\nb\n\nC\n');
    await wait(DEBOUNCE);
    expect(e.now.saveError).toMatch(/mixes line endings/);
    e.type('a\n\nb\n\nc\n');
    await wait(DEBOUNCE);
    await settle(0);
    expect(e.now.saveError).toBeNull();
    expect(onDisk('/wt/a.md')).toBe('a\r\n\r\nb\n\nc\n');
  });

  it('text typed back while it is open is written before the next file opens', async () => {
    const e = await open();
    e.type('A1');
    await wait(DEBOUNCE);
    e.type('A0');
    await e.show('/b.md');
    await settle(0);
    await settle(1);
    expect(onDisk('/wt/a.md')).toBe('A0');
  });

  it('text typed back does not overwrite a version that arrives before it is written', async () => {
    const e = await open();
    e.type('A1');
    await wait(DEBOUNCE);
    await settle(0, 'ENOSPC');
    e.type('A0');
    await externalWrite('/a.md', bytes('theirs'));
    await wait(DEBOUNCE);
    expect(written()).toEqual(['A1']);
    expect(e.now.buffer?.buffer).toBe('theirs');
  });

  it('text typed back over a write that landed is an unsaved edit when another version arrives', async () => {
    const e = await open();
    e.type('A1');
    await wait(DEBOUNCE);
    e.type('A0');
    await settle(0);
    await externalWrite('/a.md', bytes('theirs'));
    await wait(DEBOUNCE);
    expect(written()).toEqual(['A1']);
    expect(e.now.buffer).toMatchObject({ buffer: 'A0', conflict: { theirs: 'theirs' } });
  });

  it('writes nothing while a conflict is open or the file is gone', async () => {
    const e = await open();
    e.type('A1');
    await wait(DEBOUNCE);
    await settle(0, 'ENOSPC');
    await externalWrite('/a.md', bytes('theirs'));
    e.type('A0');
    await wait(DEBOUNCE);
    await externalWrite('/a.md', null);
    e.type('A2');
    e.type('A0');
    await wait(DEBOUNCE);
    expect(written()).toEqual(['A1']);
  });
});

describe('another document', () => {
  it.each(['ok', 'EIO'])(
    'switching away makes a waiting save stale, before the next file has loaded (%s)',
    async (how) => {
      const e = await open();
      e.type('A1');
      const call = await e.save();
      await e.show('/b.md');
      await settle(0, how);
      expect(call.result).toEqual({ status: 'stale' });
      expect(e.now.saveError).toBeNull();
      expect(e.now.buffer?.buffer).toBe('B0');
    },
  );

  it('a late success of one file does not clear the error of the next', async () => {
    const e = await open();
    e.type('A1');
    await wait(DEBOUNCE);
    await e.show('/b.md');
    e.type('B1');
    await wait(DEBOUNCE);
    await settle(1, 'ENOSPC');
    expect(e.now.saveError).toBe('ENOSPC');
    await settle(0);
    expect(e.now.saveError).toBe('ENOSPC');
    expect(e.now.buffer?.baseline).toBe('B0');
  });

  it.each(['ok', 'EIO'])(
    'the same path in a tree mounted at the same place is another document (%s)',
    async (how) => {
      const e = await open();
      e.type('A1');
      const call = await e.save();
      // Still waiting its turn when the tree goes: it must not land in the other one.
      e.type('A2');
      await wait(DEBOUNCE);
      host.files.set('/wt/a.md', bytes('other A'));
      host.mounts = [tree('two')];
      await e.show('/a.md');
      await settle(0, how);
      await wait(DEBOUNCE);
      expect(written()).toEqual(['A1']);
      expect(call.result).toEqual({ status: 'stale' });
      expect(e.now.saveError).toBeNull();
    },
  );

  it('an edit still waiting for its debounce does not land in the tree that took the place', async () => {
    const e = await open();
    e.type('A1');
    host.files.set('/wt/a.md', bytes('other A'));
    await e.show('/a.md', [tree('two')]);
    await wait(DEBOUNCE);
    expect(written()).toEqual([]);
    expect(e.now.buffer?.buffer).toBe('other A');
  });

  it('coming back while the last edit is still being written shows that edit', async () => {
    const e = await open();
    e.type('A1');
    await wait(DEBOUNCE);
    await e.show('/b.md');
    await e.show('/a.md');
    expect(e.now.loaded).toBe(false);
    await settle(0);
    expect(e.now.loaded).toBe(true);
    expect(e.now.buffer?.buffer).toBe('A1');
  });

  it('a write that hangs does not keep the file from opening, and is taken in when it lands', async () => {
    const e = await open();
    e.type('A1');
    await wait(DEBOUNCE);
    await e.show('/b.md');
    await e.show('/a.md');
    await wait(SAVE_TIMEOUT_MS);
    expect(e.now.buffer?.buffer).toBe('A0');
    await settle(0);
    act(() => host.listeners.forEach((l) => l({ paths: ['/a.md'], epoch: 1 })));
    await wait();
    expect(e.now.buffer?.buffer).toBe('A1');
  });

  it('text whose save failed is saved when its tree comes back', async () => {
    const e = await open();
    e.type('A1');
    await e.show('/a.md', []);
    await settle(0, 'gone');
    await e.show('/a.md', [tree()]);
    await wait(DEBOUNCE);
    await settle(1);
    expect(onDisk('/wt/a.md')).toBe('A1');
    expect(e.now.saveError).toBeNull();
  });

  it('unmounting still writes the last edit', async () => {
    const e = await open();
    e.type('A1');
    e.unmount();
    expect(written()).toEqual(['A1']);
  });
});

describe('snapshot', () => {
  it('has the edit that is not saved yet, and saves nothing', async () => {
    const e = await open();
    e.type('A1\n');
    const shot = e.now.snapshot()!;
    expect(shot).toMatchObject({ text: 'A1\n', format: { bom: false, newline: '\n' } });
    expect(raw(shot.bytes)).toBe('A1\n');
    expect(written()).toEqual([]);
    expect(e.now.snapshot()!.token).toEqual(shot.token);
    e.type('A2');
    expect(e.now.snapshot()!.token.revision).toBeGreaterThan(shot.token.revision);
    expect(raw(shot.bytes)).toBe('A1\n');
    // Its own time comes as before.
    await wait(DEBOUNCE);
    expect(written()).toEqual(['A2']);
  });

  it('has the bytes a save writes', async () => {
    host.files.set('/wt/a.md', bytes('\uFEFFone\r\ntwo\r\n'));
    const e = await open();
    e.type('one\ntwo 😀\n');
    const shot = e.now.snapshot()!;
    await e.save();
    expect(written()).toEqual([raw(shot.bytes)]);
    expect(raw(shot.bytes)).toBe('\uFEFFone\r\ntwo 😀\r\n');
  });

  it('is null while no document is loaded', async () => {
    const e = await open(null);
    expect(e.now.snapshot()).toBeNull();
    expect((await e.save()).result).toEqual({ status: 'stale' });
  });
});

describe('the format of the file', () => {
  it('a CRLF file opens clean, as \\n, and an edit changes only its own line', async () => {
    host.files.set('/wt/a.md', bytes('\uFEFFone\r\ntwo\r\n'));
    const e = await open();
    expect(e.now.buffer?.buffer).toBe('one\ntwo\n');
    e.type('one!\ntwo\n');
    await e.save();
    await settle(0);
    expect(onDisk('/wt/a.md')).toBe('\uFEFFone!\r\ntwo\r\n');
    // Our own echo is recognised in spite of the \r.
    e.type('one!\ntwo!\n');
    await externalWrite('/a.md', bytes('\uFEFFone!\r\ntwo\r\n'));
    expect(e.now.buffer?.conflict).toBeNull();
  });

  it('a change of only the line endings keeps the document and is kept', async () => {
    host.files.set('/wt/a.md', bytes('one\ntwo\n'));
    const e = await open();
    const before = e.now.identity;
    await externalWrite('/a.md', bytes('one\r\ntwo\r\n'));
    expect(e.now.identity).toEqual(before);
    e.type('one\ntwo\nthree\n');
    await e.save();
    expect(written()).toEqual(['one\r\ntwo\r\nthree\r\n']);
  });

  it('“Keep mine” keeps my line endings too', async () => {
    host.files.set('/wt/a.md', bytes('one\r\ntwo\r\n'));
    const e = await open();
    e.type('one\nmine\n');
    await externalWrite('/a.md', bytes('one\ntheirs\n'));
    act(() => e.now.resolveKeepMine());
    await e.save();
    await settle(0);
    expect(onDisk('/wt/a.md')).toBe('one\r\nmine\r\n');
    e.type('one\nmine\n+');
    await e.save();
    expect(written().at(-1)).toBe('one\r\nmine\r\n+');
  });

  it('“Take theirs” takes their line endings', async () => {
    host.files.set('/wt/a.md', bytes('one\r\ntwo\r\n'));
    const e = await open();
    e.type('one\nmine\n');
    await externalWrite('/a.md', bytes('one\ntheirs\n'));
    act(() => e.now.resolveTakeTheirs());
    e.type('one\ntheirs!\n');
    await e.save();
    expect(written()).toEqual(['one\ntheirs!\n']);
  });

  it('text that cannot be written back safely is refused, kept, and saved once it can be', async () => {
    host.files.set('/wt/a.md', bytes('a\r\n\r\nb\n\nc\n'));
    const e = await open();
    e.type('A\n+\n\nb\n\nC\n');
    expect(() => e.now.snapshot()).toThrow(/mixes line endings/);
    expect((await e.save()).result).toMatchObject({
      status: 'failed',
      message: /mixes line endings/,
    });
    expect(e.now.saveError).toMatch(/mixes line endings/);
    expect(written()).toEqual([]);
    expect(e.now.buffer?.buffer).toBe('A\n+\n\nb\n\nC\n');

    e.type('a\n+\n\nb\n\nc\n');
    await e.save();
    await settle(0);
    expect(onDisk('/wt/a.md')).toBe('a\r\n+\r\n\r\nb\n\nc\n');
    expect(e.now.saveError).toBeNull();
  });

  it('a file that is not UTF-8 is not opened', async () => {
    host.files.set('/wt/a.md', notText);
    const e = await open();
    expect(e.now.buffer).toBeNull();
    expect(e.now.loadError).toMatch(/not UTF-8/);
  });

  it('a file replaced by one that is not UTF-8 is closed when there is nothing to lose', async () => {
    const e = await open();
    await externalWrite('/a.md', notText);
    expect(e.now.buffer).toBeNull();
    expect(e.now.loadError).toMatch(/not UTF-8/);
  });

  it('a file that could not be opened is opened once it changes into text', async () => {
    const e = await open();
    await externalWrite('/a.md', notText);
    await externalWrite('/a.md', bytes('A9'));
    expect(e.now.loadError).toBeNull();
    expect(e.now.loaded).toBe(true);
    expect(e.now.buffer?.buffer).toBe('A9');
  });

  describe('under unsaved edits', () => {
    const conflicted = async () => {
      const e = await open();
      e.type('mine');
      await externalWrite('/a.md', notText);
      await wait(DEBOUNCE);
      expect(e.now.buffer?.conflict).not.toBeNull();
      expect(written()).toEqual([]);
      return e;
    };

    it('“Keep mine” overwrites it, as chosen', async () => {
      const e = await conflicted();
      act(() => e.now.resolveKeepMine());
      await wait(DEBOUNCE);
      expect(written()).toEqual(['mine']);
    });

    it('“Take theirs” leaves it alone and closes the text', async () => {
      const e = await conflicted();
      act(() => e.now.resolveTakeTheirs());
      await wait();
      expect(e.now.buffer).toBeNull();
      expect(e.now.loadError).toMatch(/not UTF-8/);
      await wait(DEBOUNCE);
      expect(written()).toEqual([]);
    });

    it('“Take theirs” opens the file if it is text again', async () => {
      const e = await conflicted();
      await externalWrite('/a.md', bytes('A0'));
      act(() => e.now.resolveTakeTheirs());
      await wait();
      expect(e.now.loadError).toBeNull();
      expect(e.now.buffer).toMatchObject({ buffer: 'A0', conflict: null });
      expect(written()).toEqual([]);
    });
  });
});

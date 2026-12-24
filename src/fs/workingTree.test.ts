import { describe, it, expect, vi } from 'vitest';

// The functions under test (joinMount/resolveWorkingTreeRoot/isWritable) are pure
// and never call the SDK; mock it only so importing workingTree.ts doesn't pull
// the SDK's extensionless ESM re-exports through vitest's strict resolver.
vi.mock('@immediately-run/sdk', () => ({
  getMounts: () => [],
  getAppMountPath: () => '/app',
}));
// mountFs now reaches the sandbox fs through the SDK's `@immediately-run/sdk/fs`
// subpath; mock it too (same reason — keep its extensionless ESM out of vitest's
// strict resolver). The functions under test never touch it.
vi.mock('@immediately-run/sdk/fs', () => ({
  sandboxFs: () => null,
  fsAvailable: () => false,
}));

import {
  joinMount,
  resolveBinding,
  resolveWorkingTreeRoot,
  isReplaced,
  isWritable,
  sameBinding,
} from './workingTree';

interface SandboxMount {
  id?: string;
  path: string;
  type: string;
  mode?: 'ro' | 'rw';
}

describe('joinMount', () => {
  it('joins a mount root with a repo-relative path', () => {
    expect(joinMount('/mnt/abc', '/src/App.tsx')).toBe('/mnt/abc/src/App.tsx');
    expect(joinMount('/mnt/abc/', 'src/App.tsx')).toBe('/mnt/abc/src/App.tsx');
    expect(joinMount('/app', '/index.html')).toBe('/app/index.html');
  });
});

describe('resolveWorkingTreeRoot', () => {
  it('prefers an explicit rw working-tree mount', () => {
    const mounts: SandboxMount[] = [{ path: '/mnt/wt', type: 'worktree', mode: 'rw' }];
    expect(resolveWorkingTreeRoot(mounts, '/app')).toBe('/mnt/wt');
  });

  it('selects the worktree port by identity even when it is read-only', () => {
    // Regression: a local/zip/space stage app exposes its worktree `ro` (the source
    // mode clamps the binding's `rw`), while the editor's OWN repo is dual-mounted
    // `rw` at `/mnt/{hash}`. Selecting by `mode === 'rw'` skipped the `ro` worktree
    // and fell back to the app's own repo, so the editor read/edited ITSELF.
    const mounts: SandboxMount[] = [
      { path: '/mnt/own', type: 'repo', mode: 'rw' },
      { path: '/mnt/wt', type: 'worktree', mode: 'ro' },
    ];
    expect(resolveWorkingTreeRoot(mounts, '/mnt/own')).toBe('/mnt/wt');
  });

  it('falls back to the app mount path when there is no worktree or rw mount', () => {
    expect(resolveWorkingTreeRoot([], '/app')).toBe('/app');
    const ro: SandboxMount[] = [{ path: '/spaces/x', type: 'firestore', mode: 'ro' }];
    expect(resolveWorkingTreeRoot(ro, '/app')).toBe('/app');
  });
});

describe('isWritable', () => {
  it('is writable by default (the repo mount has no mode)', () => {
    expect(isWritable([])).toBe(true);
    expect(isWritable([{ path: '/app', type: 'repo' }])).toBe(true);
  });

  it('is read-only when the only mount is ro', () => {
    expect(isWritable([{ path: '/spaces/x', type: 'firestore', mode: 'ro' }])).toBe(false);
  });

  it('is writable when an rw mount is present alongside an ro one', () => {
    expect(
      isWritable([
        { path: '/spaces/x', type: 'firestore', mode: 'ro' },
        { path: '/mnt/wt', type: 'worktree', mode: 'rw' },
      ]),
    ).toBe(true);
  });

  it('a downgraded worktree is read-only although the editor’s own repo is rw', () => {
    expect(
      isWritable([
        { path: '/mnt/own', type: 'repo', mode: 'rw' },
        { path: '/mnt/wt', type: 'worktree', mode: 'ro' },
      ]),
    ).toBe(false);
  });
});

describe('resolveBinding', () => {
  const own: SandboxMount = { path: '/mnt/own', type: 'repo', mode: 'rw' };
  const tree: SandboxMount = { id: 'a', path: '/mnt/wt', type: 'worktree', mode: 'rw' };
  const bound = resolveBinding(null, [own, tree]);

  it('binds to the published tree, before any other rw mount', () => {
    expect(bound).toMatchObject({ root: '/mnt/wt', worktree: true, present: true });
  });

  it('a change of access mode is the same binding', () => {
    expect(sameBinding(bound, resolveBinding(bound, [own, { ...tree, mode: 'ro' }]))).toBe(true);
  });

  it('losing the tree keeps the binding and never moves to the editor’s own repo', () => {
    const lost = resolveBinding(bound, [own]);
    expect(lost).toEqual({ ...bound, present: false });
    expect(resolveBinding(lost, [])).toEqual(lost);
    // The host re-publishes the mount to change its mode.
    expect(sameBinding(bound, resolveBinding(lost, [own, tree]))).toBe(true);
  });

  it('another tree at the same path is another binding', () => {
    expect(resolveBinding(bound, [{ ...tree, id: 'b' }]).key).not.toBe(bound.key);
  });

  it('uses a stand-in until a tree is published', () => {
    const app = resolveBinding(null, []);
    expect(app).toMatchObject({ root: null, worktree: false, present: true });
    const legacy = resolveBinding(app, [own]);
    expect(legacy).toMatchObject({ root: '/mnt/own', worktree: false });
    expect(resolveBinding(legacy, [])).toMatchObject({ root: null, present: true });
    expect(resolveBinding(legacy, [own, tree]).key).toBe(bound.key);
  });
});

describe('isReplaced', () => {
  const one: SandboxMount = { id: 'one', path: '/wt', type: 'worktree', mode: 'rw' };
  const binding = resolveBinding(null, [one]);

  it.each([
    ['the same tree', [one], false],
    ['the same tree, now read-only', [{ ...one, mode: 'ro' as const }], false],
    ['no tree', [], false],
    ['another tree somewhere else', [{ ...one, id: 'two', path: '/wt2' }], false],
    ['another tree at the same place', [{ ...one, id: 'two' }], true],
  ])('%s: %#', (_name, mounts, expected) => {
    expect(isReplaced(binding, mounts)).toBe(expected);
  });
});

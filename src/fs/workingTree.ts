// Resolve the rw working-tree mount and map repo-relative paths (the channel's
// `activeFile`, e.g. `/src/App.tsx`) to absolute sandbox paths to read/write
// through `mountFs.ts` (plan Phase 04 step 2).
//
// The editor-as-app design (Phase 01) exposes the working tree as an rw port via
// the region property `exposesWorkingTree:'rw'`, announced as a `mount-add`. Until
// that binding is wired (Phase 05), and as a robust fallback, we resolve the
// writable root from the SDK mount set: the rw mount whose path roots the repo, or
// `getAppMountPath()` (the repo's own mount, dual-mounted at `/app`).

import { getMounts, getAppMountPath, type SandboxMount } from '@immediately-run/sdk';
import { readFileText, readFileBytes, writeFileText, exists, listNames, fsAvailable } from './mountFs';

/** Join a mount root with a repo-relative path, collapsing the slash seam. */
export function joinMount(root: string, repoRelative: string): string {
  const r = root.replace(/\/+$/, '');
  const rel = repoRelative.startsWith('/') ? repoRelative : `/${repoRelative}`;
  return `${r}${rel}`;
}

const publishedTree = (mounts: SandboxMount[]): SandboxMount | undefined =>
  mounts.find((m) => m.type === 'worktree');

/**
 * The absolute root the editor reads/writes through. Selects the working tree by
 * IDENTITY — the §3.5 `worktree` port the host publishes (`type: 'worktree'`,
 * `exposesWorkingTree`) — regardless of `ro`/`rw`. A read-only source (local-dev,
 * zip cache, read-only space, anonymous GitHub viewer) is still THE tree to read;
 * writability gates SAVE only (see {@link isWritable}). Falls back to any rw mount,
 * then the app's own repo mount path.
 */
export function resolveWorkingTreeRoot(mounts: SandboxMount[], appMountPath: string): string {
  // Prefer the explicit working-tree port, ro or rw. Selecting by `mode === 'rw'`
  // alone skipped a `ro` worktree (the editor `exposesWorkingTree:'rw'`, but the
  // SOURCE mode clamps it to `ro` for local/zip/space) and fell back to
  // `appMountPath` — the editor's OWN repo, dual-mounted rw at `/mnt/{hash}` — so
  // the editor silently read and edited ITSELF instead of the session's tree.
  const worktree = publishedTree(mounts);
  if (worktree) return worktree.path;
  // Legacy fallback: any rw mount rooted at the repo, then the app's own mount.
  const rw = mounts.find((m) => m.mode === 'rw');
  if (rw) return rw.path;
  return appMountPath;
}

/** The working tree the editor is bound to. */
export interface TreeBinding {
  /** Tells two trees apart, also when they mount at the same path. */
  key: string;
  /** The absolute root to read and write through, or `null` to ask the SDK at the time
   *  of use: the app's own mount, before the host has published any tree. */
  root: string | null;
  /** Bound to the tree the host published, not to a stand-in for it. */
  worktree: boolean;
  /** False while a tree we were bound to is gone. */
  present: boolean;
}

/**
 * Follow the mount set. The same tree going away and coming back is ONE binding: the
 * host re-publishes the mount to change its access mode, and the open document must
 * survive that. A different tree is a new binding, whatever its path.
 *
 * Once bound to the published tree, losing it never falls back to another mount: the
 * editor's own repo is mounted too, often `rw`, and would be shown and edited under the
 * name of the user's file.
 */
export function resolveBinding(
  prev: TreeBinding | null,
  mounts: SandboxMount[],
): TreeBinding {
  const worktree = publishedTree(mounts);
  if (!worktree && prev?.worktree) return { ...prev, present: false };
  const mount = worktree ?? mounts.find((m) => m.mode === 'rw');
  if (!mount) return { key: 'app', root: null, worktree: false, present: true };
  return {
    key: keyOf(mount),
    root: mount.path,
    worktree: mount === worktree,
    present: true,
  };
}

const keyOf = (m: SandboxMount): string => JSON.stringify([m.type, m.id ?? null, m.path]);

/** Is another tree mounted where the bound one was? A write meant for the old tree would
 *  land in the new one. */
export function isReplaced(binding: TreeBinding, mounts: SandboxMount[]): boolean {
  const here = mounts.filter((m) => m.path === binding.root);
  return here.length > 0 && !here.some((m) => keyOf(m) === binding.key);
}

export function sameBinding(a: TreeBinding, b: TreeBinding): boolean {
  return a.key === b.key && a.present === b.present;
}

/** Is the working tree writable here? False for an `ro` mount / anonymous viewer
 *  (the native editor's read-only case — hide the save path, mark CodeMirror
 *  read-only). */
export function isWritable(mounts: SandboxMount[]): boolean {
  // The published tree speaks for itself. An `rw` mount beside it (the editor's own
  // repo) says nothing about it.
  const worktree = publishedTree(mounts);
  if (worktree) return worktree.mode !== 'ro';
  // An explicit `ro` mount with no rw sibling is read-only.
  const anyRo = mounts.some((m) => m.mode === 'ro');
  const anyRw = mounts.some((m) => m.mode === 'rw');
  if (anyRo && !anyRw) return false;
  return true;
}

/** The live working-tree accessor bound to the current mount root. Recomputed
 *  when the mount set changes (a role downgrade re-announces the mount `ro`). */
export class WorkingTree {
  private root: string;

  constructor(root: string) {
    this.root = root;
  }

  static current(): WorkingTree {
    return new WorkingTree(resolveWorkingTreeRoot(getMounts(), getAppMountPath()));
  }

  /** The tree of one binding. A write scheduled for a document keeps the tree it was
   *  scheduled for, so it cannot land in the tree that replaced it. */
  static of(binding: TreeBinding): WorkingTree {
    return binding.root === null ? WorkingTree.current() : new WorkingTree(binding.root);
  }

  abs(repoRelative: string): string {
    return joinMount(this.root, repoRelative);
  }

  read(repoRelative: string): Promise<string> {
    return readFileText(this.abs(repoRelative));
  }

  /** Raw bytes, for the image preview (R3-804) — never decoded as text. */
  readBytes(repoRelative: string): Promise<Uint8Array<ArrayBuffer>> {
    return readFileBytes(this.abs(repoRelative));
  }

  write(repoRelative: string, text: string): Promise<void> {
    return writeFileText(this.abs(repoRelative), text);
  }

  exists(repoRelative: string): Promise<boolean> {
    return exists(this.abs(repoRelative));
  }

  /** The names in the folder of a file, as far as they can be had. */
  async siblings(repoRelative: string): Promise<string[]> {
    const file = this.abs(repoRelative);
    return listNames(file.slice(0, file.lastIndexOf('/')) || '/').catch(() => []);
  }

  /** Has the port arrived (is the sandbox fs reachable)? Drives §12.7 readiness. */
  get ready(): boolean {
    return fsAvailable();
  }
}

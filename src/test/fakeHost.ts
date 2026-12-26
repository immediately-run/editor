// The host, as far as the whole app needs one in a test: the active file, the mounts, and a
// working tree at `/wt` that records every call. A test file mocks the four modules with it,
// because `vi.mock` works only on the file that it is written in:
//
//   vi.mock('@immediately-run/sdk', async () => (await import('../../test/fakeHost')).sdk);

type FsListener = (change: { paths: string[]; epoch: number }) => void;

export const host = {
  activeFile: null as string | null,
  mounts: [] as unknown[],
  files: new Map<string, string>(),
  /** Every call that leaves the app. */
  calls: [] as string[],
  /** What saving fails with, if it does. */
  writeError: null as Error | null,
  fsListeners: new Set<FsListener>(),
};

/** `files` by their path in the working tree. The first one is open. */
export function resetHost(files: Record<string, string>): void {
  host.activeFile = Object.keys(files)[0];
  mountAs('rw');
  host.files = new Map(Object.entries(files).map(([path, text]) => [`/wt${path}`, text]));
  host.calls = [];
  host.writeError = null;
}

export function mountAs(mode: 'ro' | 'rw'): void {
  host.mounts = [{ id: 'one', type: 'worktree', path: '/wt', mode }];
}

export const sandboxUtils = { addListener: () => () => {} };
export const ready = { reportReady: () => {} };
export const sdk = {
  useEditorContext: () => ({ activeFile: host.activeFile, openFiles: [], dirtyPaths: [] }),
  useHostTheme: () => 'dark',
  useFormFactor: () => ({ class: 'desktop', orientation: 'landscape', width: 1280, height: 800 }),
  useDiagnostics: () => ({ buildErrors: [], consoleEntries: [], provenance: null }),
  useMounts: () => host.mounts,
  getMounts: () => host.mounts,
  getAppMountPath: () => '/app',
  onFsChange: (listener: FsListener) => {
    host.fsListeners.add(listener);
    return () => host.fsListeners.delete(listener);
  },
  /** A host that has no Duplicate. `siblingHost.ts` is one that does. */
  prepareSibling: async () => {
    throw Object.assign(new Error('unsupported'), { code: 'unsupported' });
  },
};
export const mountFs = {
  fsAvailable: () => true,
  readFileText: async (path: string) => {
    host.calls.push(`read ${path}`);
    return host.files.get(path)!;
  },
  readFileBytes: async () => new Uint8Array([1]),
  writeFileText: async (path: string, text: string) => {
    host.calls.push(`write ${path}`);
    if (host.writeError) throw host.writeError;
    host.files.set(path, text);
  },
  listNames: async (folder: string) =>
    [...host.files.keys()].filter((path) => path.startsWith(`${folder}/`)).map((path) => path.slice(folder.length + 1)),
  exists: async (path: string) => host.files.has(path),
};

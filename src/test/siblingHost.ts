// A host that can create a copy next to the open file, behind the REAL functions of the SDK: it
// answers their messages. It follows the rules of site-main's `src/editor/siblingFiles.ts`, for
// the files of `fakeHost.ts`:
//
//   vi.mock('@immediately-run/sdk', async (original) => (await import('./test/siblingHost')).withSiblings(original));

import { host, sdk } from './fakeHost';

type Method = 'prepareSibling' | 'createSibling' | 'siblingOutcome' | 'openSibling';
type Params = Record<'path' | 'operation' | 'source' | 'name', string> & { bytes: Uint8Array };
type Made = { operation: string; path: string; entry: string };

const LIMIT = 100;
const fresh = () => ({
  /** Another tree, or another session on this one, has another. */
  session: 'one',
  /** What the working tree says, if it cannot create anything. */
  refuse: null as string | null,
  /** From before these requests. */
  old: false,
  /** The method that is worked on but never answered. */
  lose: null as Method | null,
  /** The method that waits, and until when. */
  hold: null as { method: Method; until: Promise<void> } | null,
  /** The bytes of each new file, by its path in the tree. */
  created: new Map<string, Uint8Array>(),
  entries: new Map<string, string>(),
  receipts: new Map<string, { source: string; made?: Made | string }>(),
});

export const siblings = { ...fresh(), reset: () => Object.assign(siblings, fresh()) };

const refusal = (code: string) => ({ ok: false, code, message: code, ...(code === 'too-large' && { limitBytes: LIMIT }) });
const sourceNow = () => `${siblings.session}:${host.activeFile}`;
const canWrite = () => (host.mounts as { mode: string }[])[0]?.mode === 'rw';

const answers: Record<Method, (p: Params) => unknown> = {
  prepareSibling({ path }) {
    if (siblings.old) return 'unknown-method';
    if (siblings.refuse) return siblings.refuse;
    if (path !== host.activeFile) return 'stale';
    if (!canWrite()) return 'read-only';
    const operation = `operation-${siblings.receipts.size + 1}`;
    siblings.receipts.set(operation, { source: sourceNow() });
    return { operation, source: sourceNow(), limitBytes: LIMIT };
  },
  createSibling({ operation, source, name, bytes }) {
    const receipt = siblings.receipts.get(operation);
    if (!receipt) return 'unknown';
    if (receipt.made) return 'conflict';
    const folder = host.activeFile!.slice(0, host.activeFile!.lastIndexOf('/'));
    const path = `${folder}/${name}`;
    const make = (): Made | string => {
      if (source !== receipt.source || source !== sourceNow()) return 'stale';
      if (siblings.refuse) return siblings.refuse;
      if (!canWrite()) return 'read-only';
      if (host.files.has(`/wt${path}`)) return 'exists';
      host.files.set(`/wt${path}`, new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes));
      siblings.created.set(path, bytes.slice());
      siblings.entries.set(path, `entry-${operation}`);
      return { operation, path, entry: `entry-${operation}` };
    };
    return (receipt.made = make());
  },
  siblingOutcome: ({ operation }) => siblings.receipts.get(operation)?.made ?? 'unknown',
  openSibling({ operation, source }) {
    const made = siblings.receipts.get(operation)?.made;
    if (!made) return 'unknown';
    if (source !== sourceNow()) return 'stale';
    if (typeof made === 'string' || siblings.entries.get(made.path) !== made.entry) return 'not-found';
    host.activeFile = made.path;
    return { ok: true };
  },
};

async function protocolRequest(_scheme: string, method: Method, [params]: [Params]): Promise<unknown> {
  host.calls.push(`${method} ${params.path ?? params.name ?? ''}`.trim());
  if (siblings.hold?.method === method) await siblings.hold.until;
  const answer = answers[method](params);
  if (siblings.lose === method) return new Promise(() => {});
  return typeof answer === 'string' ? refusal(answer) : { ok: true, data: answer };
}

/** The SDK with the host's part of `fakeHost.ts`, and its own functions for these requests. */
export async function withSiblings(original: () => Promise<object>) {
  Object.assign(globalThis, {
    __immediatelyRun__: { transport: { protocolRequest, sendMessage() {}, onMessage: () => ({ dispose() {} }) } },
  });
  const real = (await original()) as typeof import('@immediately-run/sdk');
  const { prepareSibling, createSibling, siblingOutcome, openSibling } = real;
  return { ...sdk, prepareSibling, createSibling, siblingOutcome, openSibling };
}

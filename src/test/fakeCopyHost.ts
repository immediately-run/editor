// A host for the duplicate dialog that behaves as IR-233 is to: one entry per name, one
// receipt per operation. `next` changes what happens to the next request.
import type { CopyPort, CreateRequest, CreateResult, OpenRequest, OpenResult, Refusal } from '../core/duplicate';

export function fakeCopyHost(...names: string[]) {
  const receipts = new Map<string, CreateResult>();
  const host = {
    /** Name → entry. */
    files: new Map(names.map((name) => [name, `theirs:${name}`])),
    created: [] as CreateRequest[],
    asked: [] as string[],
    opened: [] as string[],
    toOpen: [] as OpenRequest[],
    next: {
      refuse: null as Refusal | null,
      /** Do the work, but never answer. */
      loseReply: false,
      /** Resolves when the host may go on. */
      wait: null as Promise<void> | null,
      open: { status: 'opened' } as OpenResult,
    },
    forgetReceipts: () => receipts.clear(),
    port: {
      async create(request) {
        host.created.push(request);
        await host.next.wait;
        const { operationId, name } = request;
        const refusal: Refusal | null = host.files.has(name) ? { reason: 'exists' } : host.next.refuse;
        const result: CreateResult = refusal
          ? { status: 'refused', ...refusal }
          : { status: 'created', operationId, path: `/locales/${name}`, entry: `entry:${operationId}` };
        if (result.status === 'created') host.files.set(name, result.entry);
        receipts.set(operationId, result);
        return host.next.loseReply ? new Promise<never>(() => {}) : result;
      },
      async reconcile(operationId) {
        host.asked.push(operationId);
        return receipts.get(operationId) ?? { status: 'unknown' };
      },
      async open(request, signal) {
        host.toOpen.push(request);
        await host.next.wait;
        if (host.next.open.status === 'opened' && !signal.aborted) host.opened.push(request.copy.path);
        return host.next.open;
      },
    } satisfies CopyPort,
  };
  return host;
}

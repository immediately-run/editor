// The duplicate dialog's host: `CopyPort` over the SDK's requests for a file next to the open one.
//
// The dialog names an operation, and so does the host. The host's id counts there. It comes
// with `prepareSibling`, which creates nothing, so until that has answered it is certain that
// there is no copy.

import {
  createSibling,
  openSibling,
  prepareSibling,
  siblingOutcome,
  type CreatedSibling,
  type EditorSiblingError,
  type PreparedSibling,
} from '@immediately-run/sdk';
import { sameDocument, type DocumentToken } from '../../core/documentIdentity';
import type { CopyPort, CreateResult, OpenResult, Refusal } from '../../core/duplicate';
import type { DocumentCommands } from '../../editor/documentCommands';
import type { UseFileBuffer } from '../../hooks/useFileBuffer';

/** The file behind the text in the view, with the edits that are not saved yet. */
export type OpenFile = Pick<UseFileBuffer, 'snapshot' | 'save'>;

export interface CopySession {
  commands: DocumentCommands;
  file: OpenFile;
  /** What the host called the open file when the editor loaded it, or null if it did not say. A
   *  tree that takes the place of this one can have a file at the same path, and the editor
   *  hears of that a moment after the host. */
  source: Promise<string | null>;
}

export const copyToken = (token: DocumentToken): string => JSON.stringify(token);

const refused = (reason: Refusal['reason'], more: Omit<Refusal, 'reason'> = {}): CreateResult => ({
  status: 'refused',
  reason,
  ...more,
});

const codeOf = (error: unknown): EditorSiblingError['code'] =>
  (error as Partial<EditorSiblingError> | null)?.code ?? 'unknown';

const inMegabytes = (bytes: number): string => `${Number((bytes / 2 ** 20).toFixed(1))} MB`;

/** What the host's refusal means, or null if it does not say that nothing was created. */
function refusalOf(error: unknown): CreateResult | null {
  switch (codeOf(error)) {
    case 'exists':
      return refused('exists');
    case 'invalid-name':
      return refused('invalid-name');
    case 'too-large': {
      const { limitBytes } = error as EditorSiblingError;
      return refused('limit', limitBytes === undefined ? {} : { limit: inMegabytes(limitBytes) });
    }
    case 'forbidden':
    case 'read-only':
      return refused('denied');
    case 'unsupported':
      return refused('unsupported');
    case 'stale':
    case 'not-found': // the open file itself
      return refused('stale');
    case 'failed':
    case 'invalid-params':
    case 'no-target':
      return refused('failed');
    default:
      return null;
  }
}

const NO_ANSWER = refused('failed', { message: 'There was no answer, and nothing was created.' });

/** `session` gives the document as it is at that moment. */
export function createCopyPort(session: () => CopySession): CopyPort {
  /** By the dialog's id: the host's, or what is known without one. */
  const operations = new Map<string, PreparedSibling | 'preparing' | 'withdrawn'>();

  /** The open document, if it is still the one that `token` was read from. */
  const current = (token: string) => {
    const document = session().commands.getSnapshot();
    return document && copyToken(document.token) === token ? document : null;
  };

  return {
    async create({ operationId, name, sourceToken }) {
      // Up to the first `await`: this is the text that the user agreed to copy.
      const document = current(sourceToken);
      if (!document) return refused('stale');
      if (document.access === 'read-only') return refused('denied');
      if (document.access === 'conflict') {
        return refused('failed', { message: 'The original changed on disk. Choose a version of it first.' });
      }
      const { file, source, commands } = session();
      let bytes: Uint8Array;
      try {
        const text = file.snapshot();
        if (!text || !sameDocument(text.token, document.token)) return refused('stale');
        bytes = text.bytes;
      } catch (e) {
        return refused('failed', { message: e instanceof Error ? e.message : String(e) }); // could not be saved either
      }

      operations.set(operationId, 'preparing');
      let prepared: PreparedSibling;
      try {
        prepared = await prepareSibling(document.token.path);
      } catch (e) {
        return refusalOf(e) ?? NO_ANSWER;
      }
      const known = await source;
      // The dialog has stopped waiting, and was told that there is no copy.
      if (operations.get(operationId) === 'withdrawn') return NO_ANSWER;
      const { epoch } = commands.getSnapshot()?.token ?? {};
      if (epoch !== document.token.epoch || (known ?? prepared.source) !== prepared.source) return refused('stale');
      if (bytes.byteLength > prepared.limitBytes) {
        return refused('limit', { limit: inMegabytes(prepared.limitBytes) });
      }

      operations.set(operationId, prepared);
      try {
        return created(operationId, await createSibling(prepared, name, bytes));
      } catch (e) {
        const refusal = refusalOf(e);
        if (refusal) return refusal;
        throw e;
      }
    },

    async reconcile(operationId) {
      const operation = operations.get(operationId);
      if (operation === undefined) return { status: 'unknown' };
      if (operation === 'preparing' || operation === 'withdrawn') {
        operations.set(operationId, 'withdrawn');
        return NO_ANSWER;
      }
      try {
        return created(operationId, await siblingOutcome(operation));
      } catch (e) {
        return refusalOf(e) ?? { status: 'unknown' };
      }
    },

    async open({ copy, sourceToken }, signal): Promise<OpenResult> {
      const operation = operations.get(copy.operationId);
      if (typeof operation !== 'object') return { status: 'failed' };
      if (!current(sourceToken)) return { status: 'source-changed' };
      const saved = await session().file.save();
      if (signal.aborted) return { status: 'failed' };
      switch (saved.status) {
        case 'failed':
          return { status: 'failed', message: `The original could not be saved: ${saved.message}` };
        case 'timed-out':
          return { status: 'failed', message: 'The original is still being saved.' };
        case 'stale':
          return { status: 'source-changed' };
      }
      // It is saved as the user left it. The dialog keeps them from typing until the host answers.
      if (!current(sourceToken)) return { status: 'source-changed' };
      try {
        await openSibling(operation);
        return { status: 'opened' };
      } catch (e) {
        const code = codeOf(e);
        if (code === 'not-found') return { status: 'target-changed' };
        if (code === 'unknown') return { status: 'unknown' };
        return {
          status: 'failed',
          message: code === 'stale' ? 'Another file or project is open now.' : undefined,
        };
      }
    },
  };
}

const created = (operationId: string, { path, entry }: CreatedSibling): CreateResult => ({
  status: 'created',
  operationId,
  path,
  entry,
});

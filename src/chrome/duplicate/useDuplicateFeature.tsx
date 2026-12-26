// "Duplicate file…" in More: whether it can be done here, and its dialog.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { prepareSibling, type EditorSiblingError } from '@immediately-run/sdk';
import { within } from '../../core/debounce';
import { sameDocument, type DocumentIdentity, type DocumentToken } from '../../core/documentIdentity';
import type { CopyPort } from '../../core/duplicate';
import { samePath } from '../../core/samePath';
import { accessRefusal } from '../../core/toolbar';
import { WorkingTree } from '../../fs/workingTree';
import type { FeatureHook } from '../toolbar/feature';
import { copyToken, createCopyPort, type CopySession } from './copyPort';
import { DuplicateDialog } from './DuplicateDialog';

/** How long the dialog waits for the names in the folder, which it needs only to suggest a
 *  free one. */
const NAMES_TIMEOUT_MS = 500;

/** Refusals that hold for as long as the file is open. After any other, trying may work. */
const REFUSALS: Partial<Record<EditorSiblingError['code'], string>> = {
  // Also what a host from before this feature amounts to.
  unsupported: 'Can’t duplicate: files can’t be added safely here',
  forbidden: 'Can’t duplicate: you can’t add files to this folder',
  'read-only': 'Can’t duplicate: this folder is read-only',
};

/** Asks the host once for each file it opens. */
function useSupport(token: DocumentToken | undefined) {
  const file = token && JSON.stringify([token.mount, token.epoch, token.path]);
  const path = token?.path;
  const [answer, setAnswer] = useState<{ file: string; refusal: string | null } | null>(null);
  const source = useRef<Promise<string | null>>(Promise.resolve(null));
  useEffect(() => {
    if (!file || !path) return;
    let current = true;
    source.current = prepareSibling(path).then(
      (prepared) => {
        if (current) setAnswer({ file, refusal: null });
        return prepared.source;
      },
      (e: Partial<EditorSiblingError>) => {
        if (current) setAnswer({ file, refusal: REFUSALS[e.code ?? 'unknown'] ?? null });
        return null;
      },
    );
    return () => {
      current = false;
    };
  }, [file, path]);
  return { refusal: answer && answer.file === file ? answer.refusal : null, source };
}

export const useDuplicateFeature: FeatureHook = ({ commands, snapshot, path, file, announce, focusMore }) => {
  const writable = snapshot && snapshot.access !== 'read-only';
  const { refusal, source: hostName } = useSupport(writable ? snapshot.token : undefined);
  const [dialog, setDialog] = useState<{ mount: string; siblings: string[]; port: CopyPort } | null>(null);
  // Another tree. Nothing that was begun in the old one can go on, or be shown.
  if (dialog && snapshot && snapshot.token.mount !== dialog.mount) setDialog(null);

  const latest = useRef(file);
  useLayoutEffect(() => {
    latest.current = file;
  });

  // The row goes away while the copy loads, and with it the button that got the focus back.
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (dialog || !snapshot || !opened.current || !samePath(opened.current, snapshot.token.path)) return;
    opened.current = null;
    if (document.activeElement === document.body) focusMore();
  }, [dialog, snapshot, focusMore]);

  const open = async (source: DocumentIdentity) => {
    const names = await within(WorkingTree.current().siblings(source.path), NAMES_TIMEOUT_MS);
    const now = commands.getSnapshot();
    if (!now || !sameDocument(now.token, source)) return announce('Can’t duplicate right now');
    const session = (): CopySession => ({ commands, file: latest.current, source: hostName.current });
    const siblings = names === 'timed-out' ? [] : names;
    const host = createCopyPort(session);
    const port: CopyPort = {
      ...host,
      async open(request, signal) {
        const result = await host.open(request, signal);
        if (result.status === 'opened') opened.current = request.copy.path;
        return result;
      },
    };
    setDialog((shown) => shown ?? { mount: source.mount, siblings, port });
  };

  const close = useCallback(() => setDialog(null), []);

  const why = (snapshot && accessRefusal('duplicate', snapshot.access)) ?? refusal;
  return {
    entries: [
      {
        label: 'Duplicate file…',
        refusal: why,
        run: (document) => (why ? announce(why) : void open(document)),
      },
    ],
    dialog: dialog && (
      <DuplicateDialog
        // While the next file loads there is nothing that could be copied.
        source={{ path, token: snapshot ? copyToken(snapshot.token) : '' }}
        siblings={dialog.siblings}
        port={dialog.port}
        onClose={close}
      />
    ),
  };
};

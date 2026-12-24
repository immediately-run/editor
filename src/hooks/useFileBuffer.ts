/* eslint-disable react-hooks/refs, react-hooks/set-state-in-effect --
   This hook is the editor's imperative write/conflict engine. It (a) holds the
   latest buffer in a ref so the debounced-write and change-poll closures read the
   current value (the React-sanctioned "latest value in an async callback" pattern),
   and (b) synchronises React state from two genuinely-external systems — the
   working-tree port read and the change poll — inside effects. Neither fits the
   "derive during render" model the react-hooks compiler rules assume; the rest of
   the app keeps those rules on. */
// Orchestrates one active file: read it through the rw working-tree port into the
// pure buffer state machine (`core/buffer.ts`), debounce writes back to the port,
// and fold external changes into the §6 conflict surface. The React glue lives
// here; the decision logic (when to conflict / block / resurrect) is in the
// unit-tested pure core.
//
// External-change source: we detect external writes by re-reading the active file
// when the host's §4.2 `onFsChange` channel reports it changed. The host fans that
// stream out to ALL working-tree consumers INCLUDING us, so a batch can be the
// echo of our own debounced write; the exclusion is consumer-side (the host does
// not tag ports).
//
// That exclusion used to be "disk == buffer ⇒ it was mine", which is not sound.
// The user keeps typing while a write is in flight, so the echo of write N
// legitimately differs from the buffer by keystroke N+1 — and the §6 machine,
// unable to see an origin, called that a foreign divergence and raised a BLOCKING
// conflict against nobody. So the exclusion is now identity-based: remember the
// exact bytes we last sent and the fact that a write is in flight, and recognise
// our own echo by those. Buffer equality remains as the innermost fallback inside
// `applyExternalChange`.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getMounts, useMounts, onFsChange } from '@immediately-run/sdk';
import {
  isDirty,
  openBuffer,
  applyEdit,
  applyExternalChange,
  applyOwnWriteEcho,
  applyExternalDelete,
  applyUnreadableChange,
  resolveKeepMine as keepMine,
  resolveTakeTheirs as takeTheirs,
  markSaved,
  canSave as canSaveOf,
  serialize,
  type FileBuffer,
} from '../core/buffer';
import { debounce, within, type Debounced } from '../core/debounce';
import { imageMimeForPath } from '../core/imageFile';
import { judgeReread } from '../core/reread';
import {
  sameToken,
  startsNewDocument,
  type DocumentIdentity,
  type DocumentToken,
} from '../core/documentIdentity';
import { encodeRaw, formatOf, TextFormatError, type TextFormat } from '../core/textFormat';
import { WriteQueue, type WriteOutcome } from '../core/writeQueue';
import {
  WorkingTree,
  isReplaced,
  isWritable,
  resolveBinding,
  sameBinding,
  type TreeBinding,
} from '../fs/workingTree';

/** Compare two repo-relative paths tolerant of a leading-slash mismatch (the host
 *  pushes `/src/App.tsx`; the active file is also leading-slash, but be defensive).
 *  Exported for `useImagePreview` (R3-804), which matches fs-change batches the
 *  same way. One home: `core/samePath.ts` (R6) — re-exported here unchanged. */
export { samePath } from '../core/samePath';
import { samePath } from '../core/samePath';

/** What the host is pointing the editor at. `epoch` moves whenever that changes, so
 *  A → B → A gives the second A a different epoch from the first. */
interface Activation {
  epoch: number;
  activeFile: string | null;
  binding: TreeBinding;
}

/** The document at one moment, unsaved edits included. */
export interface BufferSnapshot {
  /** Its `revision` counts changes of the text here, not those `DocumentCommands` counts:
   *  compare it with tokens from this hook only. */
  token: DocumentToken;
  text: string;
  format: TextFormat;
  /** What a save of `text` writes: use these bytes to copy the file. */
  bytes: Uint8Array<ArrayBuffer>;
}

export type SaveResult =
  /** The file holds the text of `token`, and that is still the text in the editor. */
  | { status: 'saved'; token: DocumentToken }
  /** The text was edited, reloaded or switched away from while waiting. */
  | { status: 'stale' }
  | { status: 'failed'; message: string }
  /** No answer in {@link SAVE_TIMEOUT_MS}. The write may still land. */
  | { status: 'timed-out' };

export const SAVE_TIMEOUT_MS = 10_000;

/** A write of one revision. */
interface SaveJob {
  binding: TreeBinding;
  buffer: FileBuffer;
  token: DocumentToken;
}

export interface UseFileBuffer {
  buffer: FileBuffer | null;
  /** Which document `buffer` holds; set exactly when `buffer` is. */
  identity: DocumentIdentity | null;
  /** True while `buffer` is the file and tree the host points at now. False while the
   *  next file loads over the previous one, under an image, and while the working tree
   *  is withdrawn. {@link setText} does nothing then. */
  loaded: boolean;
  loadError: string | null;
  saveError: string | null;
  writable: boolean;
  portReady: boolean;
  setText: (next: string) => void;
  resolveKeepMine: () => void;
  resolveTakeTheirs: () => void;
  /** Flush any pending debounced write now (teardown / file switch, §12.5). It says
   *  nothing about whether the write succeeds: use {@link save} for that. */
  flush: () => void;
  /** Save the text as it is now and wait for the outcome. After a failed save this tries
   *  again. */
  save: () => Promise<SaveResult>;
  /** The text as it is now, or `null` while no document is `loaded`. Writes nothing.
   *  Throws a `TextFormatError` where a save of the text would be refused. */
  snapshot: () => BufferSnapshot | null;
}

export function useFileBuffer(activeFile: string | null): UseFileBuffer {
  const mounts = useMounts();

  // Adjusted during render, not in an effect: the first frame that knows about the
  // new file must already know that the buffer it still holds is the old one.
  const [activation, setActivation] = useState<Activation>(() => ({
    epoch: 0,
    activeFile,
    binding: resolveBinding(null, mounts),
  }));
  const nextBinding = resolveBinding(activation.binding, mounts);
  if (activation.activeFile !== activeFile || !sameBinding(activation.binding, nextBinding)) {
    const moved =
      activation.activeFile !== activeFile || activation.binding.key !== nextBinding.key;
    setActivation({
      epoch: moved ? activation.epoch + 1 : activation.epoch,
      activeFile,
      binding: nextBinding,
    });
  }
  const { epoch, binding } = activation;
  const writable = binding.present && isWritable(mounts);

  const [identity, setIdentity] = useState<DocumentIdentity | null>(null);
  const loaded = identity?.epoch === epoch && binding.present;

  const [buffer, setBufferState] = useState<FileBuffer | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** The last failed save and the {@link DocumentIdentity.generation} it was for. */
  const [failure, setFailure] = useState<{ generation: number; message: string } | null>(null);
  const saveError = failure && failure.generation === identity?.generation ? failure.message : null;
  const [portReady, setPortReady] = useState(false);
  /** Moves to read the active file again when no text of it is open. */
  const [reload, setReload] = useState(0);

  // Refs mirror the latest state for the debounced-write and poll closures.
  const bufferRef = useRef<FileBuffer | null>(null);
  const identityRef = useRef<DocumentIdentity | null>(null);
  /** Counts the changes of the text; never reset. */
  const revisionRef = useRef(0);
  /** `loaded`, for a save that is waiting. */
  const loadedRef = useRef(loaded);
  useLayoutEffect(() => {
    loadedRef.current = loaded;
  });
  const writeRef = useRef<Debounced<[SaveJob]> | null>(null);
  const [queue] = useState(() => new WriteQueue());
  /** The newest write that has not settled. */
  const openSaveRef = useRef<{ token: DocumentToken; outcome: Promise<WriteOutcome> } | null>(null);
  /** The {@link DocumentIdentity.generation} whose newest write failed. It may have landed
   *  all the same: the port gives up waiting, not the host. */
  const failedRef = useRef<number | null>(null);
  /** The last {@link DocumentIdentity.generation} handed out. */
  const generationRef = useRef(0);
  /** The epoch whose file `bufferRef` holds, for the effects. */
  const loadedEpochRef = useRef<number | null>(null);

  // ── Origin exclusion state (see the header note) ───────────────────────────
  /** The exact bytes of our most recent write, and the document they came from. An
   *  fs-change whose disk content equals this is our own echo, whatever the buffer now
   *  holds. For any other document the same bytes are news: a file that was read before
   *  our last write to it landed has to take them in. */
  const lastWriteRef = useRef<{ generation: number; path: string; text: string } | null>(null);
  /** Monotonic counter bumped every time a write is issued. A re-read captures it
   *  before its await; if the counter moved by resolution, a write of ours was
   *  issued mid-read and the read's bytes say nothing usable (R3-1163). */
  const writeSeqRef = useRef(0);
  /** An fs-change we deferred because our own write to the file was open. While one is,
   *  re-reading the path is pointless at best: the announcement can only be our own, and
   *  a read racing a write is not guaranteed to be whole. Drained when it settles. */
  const deferredRereadRef = useRef(false);
  /** Re-read generation. Re-reads overlap (a batch can announce while an earlier
   *  read is still resolving) and there is no ordering guarantee on when they come
   *  back — so an OLDER read can resolve last and fold yesterday's bytes into the
   *  buffer. That is what threw the cursor to the top of the file: a stale
   *  clean-adopt replaced the whole CodeMirror document, and a whole-document
   *  replace maps every position to 0. Only the newest read is applied. */
  const readSeqRef = useRef(0);
  /** Set by the fs-change effect so the write-settle path can drain the deferral. */
  const rereadRef = useRef<(() => void) | null>(null);

  const setBuffer = useCallback((next: FileBuffer | null) => {
    if (next?.buffer !== bufferRef.current?.buffer) revisionRef.current += 1;
    bufferRef.current = next;
    setBufferState(next);
    // Saving is blocked from here on, and that includes the edit already waiting for its
    // debounce: letting it go would overwrite the version the user is being asked about,
    // or bring back the file that was deleted. "Keep mine" schedules it again.
    if (next && (next.conflict || next.vanished)) writeRef.current?.cancel();
    if (!next) {
      loadedEpochRef.current = null;
      identityRef.current = null;
      setIdentity(null);
    }
  }, []);

  const identify = useCallback((next: DocumentIdentity) => {
    identityRef.current = next;
    setIdentity(next);
  }, []);

  /** Like `setBuffer`, for a step that can bring in text from outside. */
  const adoptBuffer = useCallback(
    (next: FileBuffer) => {
      const fresh = startsNewDocument(bufferRef.current, next);
      // A write that still waits is of the text from before.
      writeRef.current?.cancel();
      setBuffer(next);
      if (!fresh) return;
      const generation = ++generationRef.current;
      if (identityRef.current) identify({ ...identityRef.current, generation });
    },
    [setBuffer, identify],
  );

  const tokenNow = useCallback(
    (): DocumentToken | null =>
      identityRef.current && { ...identityRef.current, revision: revisionRef.current },
    [],
  );

  /** `schedule` below, for code that must not be set up again when access changes. */
  const scheduleRef = useRef<() => void>(() => {});

  /** Write one revision, after the writes to the same file that are still open. */
  const commit = useCallback(
    ({ binding, buffer: saved, token }: SaveJob): Promise<WriteOutcome> => {
      const tree = WorkingTree.of(binding);
      const target = tree.abs(saved.path);
      let raw = '';
      const outcome = queue.write(target, () => {
        if (isReplaced(binding, getMounts())) {
          throw new Error('another working tree took the place of this one');
        }
        raw = serialize(saved);
        // Record what we are about to send BEFORE awaiting: the host's fs-change
        // announcement can reach us before our own write promise resolves, and the
        // echo has to be recognisable as ours at that moment.
        lastWriteRef.current = { generation: token.generation, path: saved.path, text: raw };
        writeSeqRef.current += 1;
        return tree.write(saved.path, raw);
      });

      // An error or a success is about the document it was written from. If that is gone,
      // it must not show on, or clear the error of, the one that took its place.
      const current = () => identityRef.current?.generation === token.generation;
      const fail = (message: string) => {
        if (current()) setFailure({ generation: token.generation, message });
        else console.warn(`[useFileBuffer] save of ${saved.path} failed after it was closed: ${message}`);
      };
      const slow = setTimeout(() => {
        if (current()) fail('the working tree has not answered yet. Your text is still here.');
      }, SAVE_TIMEOUT_MS);

      const settled = outcome.then((result) => {
        clearTimeout(slow);
        if (openSaveRef.current?.outcome === settled) openSaveRef.current = null;
        const cur = bufferRef.current;
        if (result.status === 'failed') {
          if (current()) failedRef.current = token.generation;
          fail(result.message);
        }
        if (result.status === 'written' && cur && current()) {
          setFailure(null);
          failedRef.current = null;
          // Edited meanwhile, perhaps back to the text from before: that is unsaved now.
          setBuffer(cur.buffer === saved.buffer ? markSaved(cur) : applyOwnWriteEcho(cur, raw));
        }
        if (deferredRereadRef.current && !queue.isOpen(target)) {
          deferredRereadRef.current = false;
          rereadRef.current?.();
        }
        return result;
      });
      openSaveRef.current = { token, outcome: settled };
      return settled;
    },
    [queue, setBuffer],
  );

  // The debounced port write — created once.
  if (!writeRef.current) writeRef.current = debounce<[SaveJob]>((job) => void commit(job));

  /** May the file hold other text than `baseline`, because of a write of ours? */
  const unsure = useCallback(
    (cur: FileBuffer) =>
      failedRef.current === identityRef.current?.generation ||
      queue.isOpen(WorkingTree.of(binding).abs(cur.path)),
    [binding, queue],
  );

  /** Schedule a write of the current text, if a save is permitted: not while blocked by
   *  a conflict or a vanished file (§6 / §12.4), and not into a tree the text is not from. */
  const schedule = useCallback(() => {
    const cur = bufferRef.current;
    const token = tokenNow();
    if (cur && token && loaded && canSaveOf(cur, unsure(cur)) && writable) {
      writeRef.current?.({ binding, buffer: cur, token });
    } else writeRef.current?.cancel();
  }, [binding, loaded, writable, tokenNow, unsure]);
  useLayoutEffect(() => {
    scheduleRef.current = schedule;
  });

  // Track port readiness independently of the active file: the working-tree mount
  // can attach before OR after the first session push (§12.7 race), and a poll is
  // needed because the sandbox globals appear after boot, not via a React input.
  useEffect(() => {
    if (portReady) return;
    const check = () => {
      if (WorkingTree.current().ready) setPortReady(true);
    };
    check();
    const id = window.setInterval(check, 300);
    return () => window.clearInterval(id);
  }, [portReady]);

  // Load the active file when it, or the tree it lives in, changes. Flush a pending
  // write for the old file first so the user's last edit is never dropped at the
  // switch (§12.5).
  useEffect(() => {
    writeRef.current?.flush();
    // The tree was withdrawn: keep the text on screen, blocked (`loaded` is false).
    if (!binding.present) return;
    // The same tree came back around a document we already hold: keep it. The
    // fs-change effect below looks at the disk once.
    if (loadedEpochRef.current === epoch) return;
    setLoadError(null);
    if (!activeFile) {
      setBuffer(null);
      return;
    }
    if (imageMimeForPath(activeFile)) {
      // R3-804 — an image never enters the text buffer: its bytes would decode
      // to mojibake and CodeMirror would parse megabytes of garbage. KEEP the
      // previous buffer (if any) so CodeMirrorView stays mounted under the
      // image overlay — the text→image→text round trip costs no editor
      // teardown. The stale buffer is inert: the fs-change effect below no-ops
      // while `buffer.path !== activeFile`, and App suppresses its chrome.
      return;
    }
    let cancelled = false;
    const tree = WorkingTree.of(binding);
    setPortReady(tree.ready);
    // Our own last write to this file may still be open, after a quick A → B → A. Reading
    // now would show the text from before it. A write that hangs does not hold up reading.
    within(queue.idle(tree.abs(activeFile)), SAVE_TIMEOUT_MS)
      .then(() => tree.read(activeFile))
      .then((content) => {
        if (cancelled) return;
        setPortReady(true);
        setBuffer(openBuffer(activeFile, content));
        loadedEpochRef.current = epoch;
        const generation = ++generationRef.current;
        identify({ epoch, mount: binding.key, path: activeFile, generation });
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setPortReady(tree.ready);
        // Port not up yet vs a genuine read failure: the readiness gate (App)
        // shows "awaiting port" for the former; surface the latter.
        setLoadError(e instanceof Error ? e.message : String(e));
        setBuffer(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeFile, epoch, binding, reload, queue, setBuffer, identify]);

  // React to external changes via the §4.2 `onFsChange` channel: when the active
  // file appears in a change batch, re-read it and fold the result through the
  // buffer machine (clean → silent adopt, dirty → blocking conflict; a read failure
  // on a previously-present file means it vanished, §12.4). This replaces the
  // earlier re-read poll — the host now pushes the changed paths, so we re-read
  // exactly the active file exactly when it changes, not on a timer.
  //
  // Origin exclusion (see the header note): a batch can be the echo of our OWN
  // debounced write, and neither the host nor the stream tags it as ours — so we
  // recognise it here, by the bytes we sent and by whether a write of ours is
  // still open.
  useEffect(() => {
    if (!activeFile || !binding.present) return;
    let stopped = false;
    const tree = WorkingTree.of(binding);
    const writing = () => queue.isOpen(tree.abs(activeFile));
    const reread = async () => {
      const cur = bufferRef.current;
      if (!cur || cur.path !== activeFile || loadedEpochRef.current !== epoch) return;
      // Our own write is still open: this announcement can only be that write, and
      // reading now would race it. Reconcile once it settles.
      if (writing()) {
        deferredRereadRef.current = true;
        return;
      }
      const seq = ++readSeqRef.current;
      // The write-sequence snapshot: a write issued while the read is out moves
      // `writeSeqRef`, and the read's bytes then describe neither the baseline
      // nor our newest write — the read is void, whatever it brought back.
      const seqAtStart = writeSeqRef.current;
      try {
        const disk = await tree.read(activeFile);
        // A newer re-read overtook us: its bytes are the truth, ours are history.
        if (stopped || seq !== readSeqRef.current) return;
        // Re-read the LIVE buffer, not the pre-await snapshot: a write of ours may
        // have re-baselined it while this read was out.
        const now = bufferRef.current;
        if (!now || now.path !== activeFile) return;
        const last = lastWriteRef.current;
        const verdict = judgeReread({
          disk,
          baseline: now.baseline,
          lastWrite: last?.generation === identityRef.current?.generation ? last : null,
          activePath: activeFile,
          openWrites: writing() ? 1 : 0,
          seqAtStart,
          seqNow: writeSeqRef.current,
        });
        if (verdict === 'void') {
          // A read that overlaps a write of ours says nothing. Reconcile once the
          // write settles; with none open, the move was issued-then-settled during
          // the await — re-run now. Each void is caused by one issued write, so
          // the re-runs are bounded by the user's typing, never a spin.
          if (writing()) deferredRereadRef.current = true;
          else rereadRef.current?.();
          return;
        }
        if (verdict === 'unchanged') return;
        if (verdict === 'own-echo') {
          // Exactly the bytes we last sent — our echo, never a foreign change,
          // even if the user has typed since.
          setBuffer(applyOwnWriteEcho(now, disk));
          return;
        }
        // external — say why the bytes were judged foreign, once per verdict, so
        // the next conflict report needs no reproduction. Lengths and flags only,
        // never the text: file contents are the user's.
        const lw = lastWriteRef.current;
        if (isDirty(now)) {
          console.warn(
            `[useFileBuffer] re-read judged external for ${activeFile}: ` +
              `disk=${disk.length}B baseline=${now.baseline.length}B lastWrite=${(lw?.text ?? '').length}B ` +
              `diskPrefixOfLastWrite=${(lw?.text ?? '').startsWith(disk)} ` +
              `writeSeq ${seqAtStart}→${writeSeqRef.current}`,
          );
        }
        adoptBuffer(applyExternalChange(now, disk));
      } catch (e) {
        if (stopped || seq !== readSeqRef.current) return;
        if (e instanceof TextFormatError) {
          // Someone replaced the file with something that is not text. Editing on would
          // overwrite it, so that needs the user's choice like any other conflict.
          const now = bufferRef.current;
          if (now && isDirty(now) && !now.vanished) {
            setBuffer(applyUnreadableChange(now, e.message));
          } else {
            setLoadError(e.message);
            setBuffer(null);
          }
          return;
        }
        // Distinguish a vanished file from a transient unreadable fs.
        const gone = !(await tree.exists(activeFile));
        if (!stopped && gone && bufferRef.current?.path === activeFile) {
          setBuffer(applyExternalDelete(bufferRef.current));
        }
      }
    };
    // The write-settle path drains a deferral through this.
    rereadRef.current = () => void reread();
    // Already loaded means the tree was withdrawn and came back. Changes made in
    // between were not announced to us, and text that could not be saved then can be now.
    if (loadedEpochRef.current === epoch) {
      void reread().then(() => !stopped && scheduleRef.current());
    }
    const unsubscribe = onFsChange((change) => {
      // epoch 0 is the empty initial (fires immediately on subscribe) — nothing to
      // re-read. Otherwise re-read iff the active file is in this batch.
      if (change.epoch === 0) return;
      if (!change.paths.some((p) => samePath(p, activeFile))) return;
      // Nothing to compare with: the file could not be opened, perhaps because it was
      // only half written.
      if (bufferRef.current) void reread();
      else setReload((n) => n + 1);
    });
    return () => {
      stopped = true;
      rereadRef.current = null;
      // A deferral belongs to the file we are leaving; the load effect re-reads
      // the new one from scratch.
      deferredRereadRef.current = false;
      unsubscribe();
    };
  }, [activeFile, epoch, binding, queue, setBuffer, adoptBuffer]);

  // Flush the pending write on unmount so a debounced edit isn't lost on a
  // branch-switch remount / revocation (§12.5).
  useEffect(() => {
    const w = writeRef.current;
    return () => w?.flush();
  }, []);

  const setText = useCallback(
    (next: string) => {
      const cur = bufferRef.current;
      if (!cur || !loaded) return;
      setBuffer(applyEdit(cur, next));
      schedule();
    },
    [setBuffer, loaded, schedule],
  );

  const resolveKeepMine = useCallback(() => {
    const cur = bufferRef.current;
    if (!cur || !loaded) return;
    setBuffer(keepMine(cur));
    schedule();
  }, [setBuffer, loaded, schedule]);

  const resolveTakeTheirs = useCallback(() => {
    const cur = bufferRef.current;
    if (!cur || !loaded) return;
    if (cur.conflict?.unreadable) {
      // Read it again, for the reason or because it is text by now.
      setBuffer(null);
      setReload((n) => n + 1);
    } else adoptBuffer(takeTheirs(cur));
  }, [adoptBuffer, setBuffer, loaded]);

  const flush = useCallback(() => writeRef.current?.flush(), []);

  const save = useCallback(async (): Promise<SaveResult> => {
    const cur = bufferRef.current;
    const token = tokenNow();
    // The mount differs when the caller kept this function from before a change of tree.
    if (!cur || !token || !loadedRef.current || token.mount !== binding.key) {
      return { status: 'stale' };
    }
    if (cur.conflict) {
      return { status: 'failed', message: 'the file changed on disk. Choose a version first.' };
    }
    if (cur.vanished) return { status: 'failed', message: 'the file was removed' };

    const open = openSaveRef.current;
    let outcome: Promise<WriteOutcome> | null = null;
    if (open && sameToken(open.token, token)) outcome = open.outcome;
    else if (canSaveOf(cur, unsure(cur))) {
      if (!writable) return { status: 'failed', message: 'the working tree is read-only' };
      writeRef.current?.cancel();
      outcome = commit({ binding, buffer: cur, token });
    }
    const result = outcome && (await within(outcome, SAVE_TIMEOUT_MS));

    const now = tokenNow();
    if (!loadedRef.current || !now || !sameToken(now, token)) return { status: 'stale' };
    if (result === 'timed-out') return { status: 'timed-out' };
    if (result?.status === 'failed') return result;
    if (result?.status === 'superseded') return { status: 'stale' };
    return { status: 'saved', token };
  }, [binding, writable, unsure, commit, tokenNow]);

  const snapshot = useCallback((): BufferSnapshot | null => {
    const cur = bufferRef.current;
    const token = tokenNow();
    if (!cur || !token || !loadedRef.current) return null;
    return {
      token,
      text: cur.buffer,
      format: formatOf(cur.source ?? cur.baseline),
      bytes: encodeRaw(serialize(cur)),
    };
  }, [tokenNow]);

  return {
    buffer,
    identity,
    loaded,
    loadError,
    saveError,
    writable,
    portReady,
    setText,
    resolveKeepMine,
    resolveTakeTheirs,
    flush,
    save,
    snapshot,
  };
}

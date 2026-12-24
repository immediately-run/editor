// The per-file editor buffer state machine — the security-critical core of the
// editor app (EDITOR_AS_APP_SPEC §6, plan Phase 04 step 4). Pure and exhaustively
// unit-tested; the React surface (CodeMirror, the working-tree port) only drives
// these transitions and renders the result.
//
// The editor anchors a *save to GitHub*. So the load-bearing invariant is: an
// external write to a file the user is editing must NEVER silently substitute
// bytes into the about-to-be-saved buffer. A dirty buffer that receives an
// external change enters a BLOCKING conflict and save is refused until the user
// resolves it; the user's keystrokes are never touched. (Spec §6 / threat M6.)

import { formatOf, toRaw, toText } from './textFormat';

/** A file the editor has open. `baseline` is the working-tree content as the app
 *  last observed it (the bytes a save would currently be based on); `buffer` is
 *  what the user is editing. `dirty` ⟺ the two differ.
 *
 *  What comes from or goes to the file is raw (`core/textFormat.ts`): it has the byte
 *  order mark and the file's own line endings. `buffer` has neither. */
export interface FileBuffer {
  path: string;
  /** Working-tree content as last read/written by this app, raw. */
  baseline: string;
  /** Current editor content (the user's live keystrokes). */
  buffer: string;
  /** A pending external change to this file that arrived while the buffer was
   *  dirty — the bytes another writer put on disk, raw. Non-null ⟺ blocking conflict.
   *  `unreadable` says why, when those bytes are not text. */
  conflict: { theirs: string; unreadable?: string } | null;
  /** The file was deleted/renamed out from under the open buffer (spec §12.4). */
  vanished: boolean;
  /** Set by "keep mine" until the next save: the raw content `buffer` was edited from.
   *  `baseline` is theirs then, and their line endings are not the user's. */
  source?: string;
}

/** Open `path` with freshly-read working-tree `content` (a clean buffer). */
export function openBuffer(path: string, content: string): FileBuffer {
  return {
    path,
    baseline: content,
    buffer: toText(content),
    conflict: null,
    vanished: false,
  };
}

/** The raw content a save of this buffer writes. Throws a `TextFormatError` when the
 *  line endings of the file cannot be kept. */
export function serialize(b: FileBuffer): string {
  const source = b.source ?? b.baseline;
  return toRaw(b.buffer, formatOf(source), source);
}

/** True ⟺ the buffer differs from the working-tree baseline (unsaved edits). */
export function isDirty(b: FileBuffer): boolean {
  return b.buffer !== toText(b.baseline);
}

/**
 * Whether a save (debounced write to the rw port) is currently permitted. Save is
 * BLOCKED while a conflict is unresolved or the file vanished — writing then would
 * either clobber an external change the user hasn't seen, or resurrect a deleted
 * file (spec §6 / §12.4). A clean buffer has nothing to save, unless `unsure`: a write of
 * ours may have left other text in the file than `baseline`.
 */
export function canSave(b: FileBuffer, unsure = false): boolean {
  return (isDirty(b) || unsure) && b.conflict === null && !b.vanished;
}

/** The user typed: replace the buffer. Never touches `baseline`/`conflict` — a
 *  conflict, once raised, stays until explicitly resolved. */
export function applyEdit(b: FileBuffer, next: string): FileBuffer {
  return { ...b, buffer: next };
}

/**
 * An external write to this file landed (delivered by the host's fs-change
 * fan-out; this app is origin-excluded from its own writes — Phase 01). Behaviour
 * per spec §6:
 *   - clean buffer  → adopt silently (re-read replaces the buffer).
 *   - dirty buffer  → do NOT modify the buffer; raise a blocking conflict.
 * A file that had vanished and is now re-created clears the vanished flag and is
 * treated as the external content arriving.
 */
export function applyExternalChange(b: FileBuffer, theirs: string): FileBuffer {
  if (isDirty(b) && !b.vanished) {
    // Dirty: keep the user's keystrokes untouched; surface the conflict. If the
    // incoming bytes equal what the user already typed, there is nothing to
    // resolve — just re-baseline (now clean).
    if (toText(theirs) === b.buffer) return openBuffer(b.path, theirs);
    return { ...b, conflict: { theirs } };
  }
  // Clean (or previously vanished): adopt the new content as the new baseline.
  return openBuffer(b.path, theirs);
}

/** Another writer put something on disk that is not text, under unsaved edits. This
 *  blocks like any other conflict. There is no text to show or to take, so `theirs` is
 *  a lone replacement character. */
export function applyUnreadableChange(b: FileBuffer, reason: string): FileBuffer {
  return { ...b, conflict: { theirs: '\uFFFD', unreadable: reason } };
}

/**
 * The working tree now holds bytes **this app wrote** — the echo of our own save
 * coming back on the fs-change stream. Re-baseline onto them; never a conflict.
 *
 * This is the editor's origin exclusion, and it is deliberately identity-based
 * ("are these the bytes I sent?") rather than the equality it used to rely on
 * ("does disk match my buffer?"). Buffer equality is not a sound test for "mine":
 * the user keeps typing while the write is in flight, so by the time the echo
 * lands the buffer has legitimately moved on and `applyExternalChange` sees a
 * divergence that has no external writer behind it — a blocking conflict raised
 * against nobody, on the second keystroke.
 *
 * The buffer is untouched, so if the user has typed on it stays dirty against the
 * new baseline and the next debounced write saves the rest.
 */
export function applyOwnWriteEcho(b: FileBuffer, ours: string): FileBuffer {
  // A vanished file is not resurrected by its own stale echo (§12.4), and a
  // conflict already raised is the user's to resolve — neither is ours to clear.
  if (b.vanished || b.conflict) return b;
  return { ...b, baseline: ours };
}

/** The active/open file was deleted or renamed externally (spec §12.4). Mark it
 *  vanished; the app shows a placeholder and must NOT write the path back (which
 *  would resurrect the file). The user's buffer is preserved in case they want to
 *  copy it out, but save stays blocked. */
export function applyExternalDelete(b: FileBuffer): FileBuffer {
  return { ...b, vanished: true, conflict: null };
}

/** Resolve a conflict by keeping the user's version. The external bytes become the
 *  new baseline (so the buffer is still dirty and a save will overwrite them with
 *  the user's content), and the block lifts. */
export function resolveKeepMine(b: FileBuffer): FileBuffer {
  if (!b.conflict) return b;
  return {
    ...b,
    baseline: b.conflict.theirs,
    source: b.source ?? b.baseline,
    conflict: null,
  };
}

/** Resolve a conflict by taking the external version. The buffer is replaced with
 *  their bytes (the user's edits are discarded) and the buffer becomes clean. */
export function resolveTakeTheirs(b: FileBuffer): FileBuffer {
  if (!b.conflict) return b;
  return openBuffer(b.path, b.conflict.theirs);
}

/** A debounced write of the current buffer committed to the working tree: the
 *  buffer is now the baseline (clean). Only valid when {@link canSave} held. */
export function markSaved(b: FileBuffer): FileBuffer {
  return { ...b, baseline: serialize(b), source: undefined };
}

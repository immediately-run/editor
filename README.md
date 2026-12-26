# editor — the immediately.run code editor, as a forkable app

This is the immediately.run **editor**, reclassified from host kernel into a
**forkable system app** (`EDITOR_AS_APP_SPEC`, plan `docs/plans/editor-as-app/`,
roadmap R3-54 / Phase 04). It renders **raw CodeMirror 6** in an opaque iframe and
reaches the kernel **only through the SDK** — the read-write working-tree port, the
editor-session channels, and the session intents. It is a drop-in successor to the
native `Edit.tsx` + `EditorTabs.tsx` surface.

## The boundary (don't cross it)

The kernel owns the **document** — the working-tree bytes, transpilation, the
COW/journal, the Sandpack client. This app owns the **view** — CodeMirror state,
cursor, undo, tabs, decorations. The app never drives the transpile loop and never
hosts `SandpackProvider`; it edits a kernel-owned document over the SDK.

## How it works

- **Content over the rw port.** The active file (from the editor-session channel) is
  read through the working-tree mount (`src/fs/mountFs.ts`, reused from the
  file-explorer app; `src/fs/workingTree.ts` maps repo-relative paths to the mount).
  Every keystroke updates the in-iframe CodeMirror state at **0 hops**.
- **Debounced write — the sole timing knob.** Edits are debounced
  (`src/core/debounce.ts`) and written back to the rw port. We debounce the **write**,
  not compilation: the host recompiles **immediately** whenever its ZenFS watch
  observes a write (host `recompileMode:'immediate'`), so there is no `recompileDelay`
  to match. A pending write is **flushed before teardown** (branch-switch remount /
  grant revocation) so the user's last edit is never silently dropped (spec §12.5).
- **A save has an outcome.** `useFileBuffer().save()` writes the text as it is now and
  resolves to `saved`, `stale` (edited or switched away from meanwhile), `failed` or
  `timed-out`. `flush()` only starts the write. Writes to one file run one after the
  other (`src/core/writeQueue.ts`), and a result counts only for the document it was
  written from. `snapshot()` gives the current text and the bytes a save would write,
  without writing.
- **The file keeps its format.** The editor shows text with `\n` and no byte order mark.
  Saving puts back the mark and the file's line endings, line by line where a file mixes
  them (`src/core/textFormat.ts`). Bytes that are not UTF-8 are not opened, and text that
  cannot be written back safely is not saved. Both say why.
- **The §6 conflict surface.** An external write to a file with unsaved edits does
  **not** modify the buffer — it raises a **blocking** conflict (*keep mine* / *take
  theirs* / *show diff*) and **blocks save** until resolved. The user's keystrokes are
  never touched. A clean buffer re-reads silently. This is the code-integrity
  invariant: the editor anchors "Save to GitHub", so silent byte-substitution into the
  about-to-be-saved buffer is rejected (`src/core/buffer.ts`, threat M6).
  In a pane up to 260 px high this notice and the read-only one fold into a button in the row
  of the toolbar or the Find bar, with the same choices in a sheet (`useNotice`).
- **One document, one history.** Every load, silent reload and *take theirs* starts a new
  document (`src/core/documentIdentity.ts`) with a new CodeMirror state, so undo never
  reaches into another file and showing text is never mistaken for an edit. Theme, layout
  and access changes keep the history. While the next file loads, an image covers the
  pane, a conflict is open or the tree is withdrawn, nothing can change the text.
- **Controls act through `DocumentCommands`** (`src/editor/documentCommands.ts`), which
  gives a token for the document as it is now and refuses a command whose token is out of
  date. Don't hand a control the `EditorView`.
- **One row of controls** (`src/chrome/toolbar/`): Undo, Redo and More. Find and Duplicate
  file have a slot each, `useFindFeature` and `useDuplicateFeature`. A slot that returns
  null shows nothing; `feature.ts` says what one can add.
- **"Duplicate file…" never writes a file itself** (`src/chrome/duplicate/copyPort.ts`). The
  host creates the copy in one step, or refuses, and opens it only while the original is still
  the open file. It gets the bytes that a save would write at the moment of *Create copy*. A
  reply that is lost is not a failure, so nothing here tries again by itself. *Open copy* first
  waits until the original is saved. A host that cannot do this leaves the entry disabled, with
  the reason.
- **Searching never moves the selection.** Replacing one match does, to the end of what it
  inserted, and closing Find then puts it back. `Finder` (`src/editor/search/finder.ts`)
  has the query and the scan; the editor state has the matches, the current one and the way
  back (`searchPlace.ts`), so edits move them along. Any other move of the selection is the
  user's or a jump to a build error, and the search follows it.
- **A reload keeps the reader's place** by the number of the line (`src/editor/sameLine.ts`):
  what the view shows, the current match, and where closing Find goes back to.
- **Replacing goes through a preview** (`src/editor/search/replacement.ts`). It uses the
  ranges of one scan (`matches.ts`), applies them as one undo step or not at all, and returns
  a receipt that can undo that step until the document changes again. `Replacer`
  (`replacer.ts`) keeps what the row and the confirmation show, and ends with the search. An
  open confirmation is off for good once the text or the access has changed.
- **Active-file-vanished (§12.4).** A file deleted/renamed under the open buffer shows
  a "this file was removed" placeholder and is **never written back** (no
  resurrection).
- **No tab strip.** The active file is driven entirely by the session channel; the
  app renders only that file and shows no tab bar. The host owns file switching, so
  this surface holds no local tab state.
- **Diagnostics, theme, form-factor** ride their channels (`useDiagnostics`,
  `useHostTheme`, `useFormFactor`).

## Security invariants

- **Opaque origin, SDK-only.** The app never assumes same-origin and never touches
  `window.parent`; it reaches the kernel exclusively through the SDK.
- **Writes only the files the user edits.** The vanished handler explicitly does not
  re-create a deleted file — a buggy/forked editor's blast radius is bounded to
  user-driven edits in the user's own working copy.
- **No `contribute:*`.** The app cannot push. Saving to GitHub stays a separate,
  separately-consented authority. A fork scribbles only in the user's own working copy.

## Status

**Phase 04 — parity-in-isolation.** Built behind the kernel kill-switch; **not yet
bound to `panel.editor`** (that flip + the native-editor deletion is Phase 05,
operator-gated on `HOST_ORIGIN_HARDENING` + a deploy). Two host-side dependencies are
not on `main` yet and have documented stand-ins here:

- **`onFsChange` channel (Phase 02).** External-change detection currently uses a
  low-frequency re-read poll (`src/hooks/useFileBuffer.ts`); swap it for the channel
  subscription when it lands — the buffer transitions are unchanged.
- **Host ZenFS-watch recompile + per-port origin-exclusion (Phase 01).** The write
  debounce here assumes the host recompiles on watch and excludes this port from the
  fs-change fan-out.

## Tests

The decision logic is pure and unit-tested (`src/core/*.test.ts`): the conflict state
machine, the readiness race, diagnostics mapping, the debounce flush/cancel, language
selection, the working-tree resolver, and the naming and states of "Duplicate file…"
(`copyName.ts`, `duplicate.ts`). The React surface has jsdom smoke tests
(`src/App.test.tsx`).

`src/App.duplicate.test.tsx` runs "Duplicate file…" in the whole app, over the SDK's own
functions. `src/test/siblingHost.ts` answers their messages by the rules of the real host. The
dialog by itself has `src/test/fakeCopyHost.ts`.

```sh
npm install
npm test       # vitest
npm run build  # tsc -b && vite build
```

### Verify standalone (the harness)

Because the app is not yet bound to `panel.editor` (Phase 05), there is no live host
to drive it. `npm run dev:harness` runs it against a dev-only mock
(`src/dev/sdkMock.ts`, aliased in by `vite.harness.config.ts`) that supplies what the
host normally would — the editor-session channel (active file + open tabs) and an
in-memory rw working-tree port with seed files. Open `/harness.html` and exercise the
real surface: typing → debounced port write, tab switch/close intents, theme, and the
§6 conflict / §12.4 vanished states. The page exposes `window.__editorHarness` so a
scripted browser session can drive scenarios:

```js
__editorHarness.externalWrite('/app/src/App.tsx', '…')  // dirty buffer → §6 conflict
__editorHarness.externalDelete('/app/src/App.tsx')       // → §12.4 vanished placeholder
__editorHarness.setTheme('light'); __editorHarness.activate('/src/main.tsx')
```

The harness is dev-only — production builds use the real SDK (`vite.config.ts`).

## Forking

Fork it, edit it, run it — it is an ordinary immediately.run app. A fork inherits a
read-write port to **your own** working copy (the `exposesWorkingTree:'rw'` region
property), so its blast radius is self-contained. It cannot push and cannot reach
another user's tree.


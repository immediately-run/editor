// The raw CodeMirror 6 surface (plan Phase 04 §4.0). A thin React wrapper that
// owns an `EditorView` imperatively. The view is created once. Within one document it
// is only *reconfigured* as theme, access and diagnostics change, so the user's cursor,
// selection and undo history survive prop churn. A new document (`identity`) gets a new
// editor STATE in the same view: undo must never reach into another file, and putting
// text on screen is not an edit. Every keystroke updates the in-iframe state at 0 hops
// and reports the new text up via `onChange`; persistence is debounced upstream.

import { useEffect, useLayoutEffect, useRef } from "react";
import { ChangeSet, EditorState, Compartment, type Extension, type Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { baseExtensions } from "./codemirrorSetup";
import { languageExtension } from "./language";
import { editorTheme } from "./theme";
import { searchKeymap } from "./search/keys";
import { searchExtension, searchPlace } from "./search/searchPlace";
import { toCodeMirrorMarks, type SourceError } from "../core/diagnostics";
import {
  sameDocument,
  type DocumentAccess,
  type DocumentIdentity,
} from "../core/documentIdentity";
import type { DocumentCommands } from "./documentCommands";
import type { HostTheme } from "@immediately-run/sdk";

/** Path comparison that survives the leading-slash difference between the host's
 *  normalized form (`/src/App.tsx`) and a caller's repo-relative one. */
const normalize = (p: string): string => (p.startsWith("/") ? p : `/${p}`);

export interface CodeMirrorViewProps {
  /** Repo-relative path of the file being edited (drives language + diagnostics). */
  path: string;
  /** Which document `doc` is. The view takes `doc` when this changes and only then;
   *  in between the view is ahead and `doc` is the echo of the user's own edits. */
  identity: DocumentIdentity;
  doc: string;
  access: DocumentAccess;
  /** Kept up to date with this view, for the controls around it. */
  commands: DocumentCommands;
  theme: HostTheme;
  /** Build errors for the active file (already filtered upstream is fine; this
   *  filters again by path defensively). */
  errors: SourceError[];
  /** R3-388 — a one-shot request to put the caret somewhere in this document, or
   *  `null`. Withhold it while the document is not the active one: applying it uses
   *  it up. Applied once per `nonce`: two clicks on the SAME diagnostic must move
   *  the caret twice, and every value between here and the host is de-duped, so the
   *  nonce is the only thing that makes a repeat distinguishable. `line`/`column` are
   *  1-indexed and are what the CALLER asked for — clamping to this document happens
   *  here, which is why the host never has to resolve (and therefore never reveals)
   *  how long the file is. */
  selection: {
    path: string;
    line: number;
    column?: number;
    nonce: number;
  } | null;
  onChange: (next: string) => void;
}

/** The line that is on top now, as what scrolls back to it in a `next` text. `null` in a hidden
 *  pane: that says it is at the start, but the browser scrolls it back when it is shown. */
function placeOf(view: EditorView) {
  if (view.scrollDOM.clientHeight === 0) return null;
  // The last reload may not have been drawn yet. Asking for the layout finishes that; until
  // then the snapshot would be of the guessed one.
  view.elementAtHeight(0);
  const { doc } = view.state;
  const snapshot = view.scrollSnapshot();
  const { number, from } = doc.lineAt(snapshot.value.range.from);
  // The snapshot has an offset, and a change further up makes that another line. So move it
  // to where the line with this number starts, or to the end of a text that has fewer.
  return (next: Text) => {
    const to = number <= next.lines ? next.line(number).from : next.length;
    return snapshot.map(ChangeSet.of({ from: 0, to: from, insert: next.slice(0, to) }, doc.length));
  };
}

export function CodeMirrorView({
  path,
  identity,
  doc,
  access,
  commands,
  theme,
  errors,
  selection,
  onChange,
}: CodeMirrorViewProps) {
  const host = useRef<HTMLDivElement | null>(null);
  const view = useRef<EditorView | null>(null);
  // R3-388 — the caret request (nonce) this component has applied; see below.
  const lastAppliedNonce = useRef<number | null>(null);
  // The document the view shows.
  const shown = useRef<DocumentIdentity | null>(null);
  // The latest props, for the listener and for building a state (updated post-render).
  const latest = useRef({ path, identity, doc, access, commands, theme, onChange });

  // Layout effects throughout: the view has to follow a switch, a conflict or a lost
  // grant in the same commit, before the browser can deliver another keystroke to it.
  useLayoutEffect(() => {
    latest.current = { path, identity, doc, access, commands, theme, onChange };
  });

  // Compartments let us reconfigure single facets without rebuilding the state.
  const themeC = useRef(new Compartment());
  const accessC = useRef(new Compartment());

  // Create the view once. The document effect below fills it.
  useLayoutEffect(() => {
    if (!host.current) return;
    const v = new EditorView({
      parent: host.current,
      // The last word on edits, whoever dispatches them. `readOnly` alone only asks
      // CodeMirror's commands to hold back, which "undo selection" (Ctrl+U) does not do,
      // and it also dispatches with `filter: false`, so a change filter would not see it.
      dispatchTransactions: (trs, target) => {
        if (trs.some((tr) => tr.docChanged && tr.startState.readOnly)) return;
        target.update(trs);
      },
    });
    view.current = v;
    shown.current = null;
    // A fresh view has applied nothing. The nonce ledger is a ref and outlives the
    // view under a StrictMode-style effect double-run (mount → cleanup → mount), so
    // without this reset the SECOND view — the one that stays on screen — would skip
    // a request the first, already-destroyed view had consumed.
    lastAppliedNonce.current = null;
    return () => {
      latest.current.commands.hide(v);
      v.destroy();
      view.current = null;
    };
  }, []);

  // Show a document: a new state, hence an empty history, the caret at the start, and
  // no transaction that could be mistaken for the user's edit.
  useLayoutEffect(() => {
    const v = view.current;
    if (!v || (shown.current && sameDocument(shown.current, identity))) return;
    const now = latest.current;
    // A reload of the same file keeps the reader's place; another file starts on top. The
    // place is a line number: a number of pixels is another line in a new state, which has yet
    // to measure its lines.
    const reloaded = shown.current?.epoch === identity.epoch;
    const place = reloaded ? placeOf(v) : null;
    v.setState(
      EditorState.create({
        doc: now.doc,
        extensions: [
          // First, so that a match is one mark around the colors of the syntax.
          searchExtension,
          searchKeymap(() => latest.current.commands.searchKeys),
          baseExtensions,
          languageExtension(now.path),
          themeC.current.of(editorTheme(now.theme)),
          accessC.current.of(accessExtension(now.access)),
          EditorView.updateListener.of((u) => {
            const searched = searchPlace(u.startState) !== searchPlace(u.state);
            if (!u.docChanged && !u.selectionSet && !searched) return;
            const { commands: c, onChange: report } = latest.current;
            c.changed(u.view, u.docChanged);
            if (u.docChanged) report(u.state.doc.toString());
          }),
        ],
      }),
    );
    if (place) v.dispatch({ effects: place(v.state.doc) });
    if (!reloaded) v.scrollDOM.scrollTop = 0;
    shown.current = identity;
    now.commands.show(v, identity, now.access);
  }, [identity]);

  useLayoutEffect(() => {
    view.current?.dispatch({
      effects: themeC.current.reconfigure(editorTheme(theme)),
    });
  }, [theme]);

  useLayoutEffect(() => {
    view.current?.dispatch({
      effects: accessC.current.reconfigure(accessExtension(access)),
    });
    latest.current.commands.setAccess(access);
  }, [access]);

  // R3-388 — apply a one-shot caret request.
  //
  // `[identity]` is in the deps, not just `[selection]`, and that is the load-bearing part:
  // the host announces the target immediately after switching the active file, so the
  // request routinely arrives BEFORE this view has the new document. Reacting only to
  // the selection would land the caret in the outgoing file, or nowhere. Re-running on
  // `identity` lets the same nonce apply once the right text is in the view.
  useLayoutEffect(() => {
    const v = view.current;
    if (!v || !selection) return;
    if (lastAppliedNonce.current === selection.nonce) return;
    // The target is for a specific file; ignore it until this view is showing that
    // file, rather than moving the caret in whatever happens to be open.
    if (normalize(selection.path) !== normalize(path)) return;
    // Clamp, don't fail: a diagnostic outlives the edit that shortened its file, and
    // landing on the last line beats not navigating at all.
    const lineNo = Math.min(
      Math.max(1, Math.floor(selection.line)),
      v.state.doc.lines,
    );
    const line = v.state.doc.line(lineNo);
    const col = selection.column ? Math.floor(selection.column) : 1;
    const pos = Math.min(line.from + Math.max(0, col - 1), line.to);
    lastAppliedNonce.current = selection.nonce;
    v.dispatch({
      selection: { anchor: pos },
      // Centred rather than `"nearest"`: the caller is sending someone to a problem
      // they have not seen, so context above and below it is the point. A reveal that
      // parks the line at the very bottom of the viewport reads as having missed.
      effects: EditorView.scrollIntoView(pos, { y: "center" }),
    });
    // Focus is NOT taken. The caller is a panel the user is driving with the keyboard;
    // stealing focus here would break arrow-key traversal of the problems list.
  }, [selection, identity, path]);

  // Push diagnostics into CodeMirror's lint state.
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const text = v.state.doc.toString();
    const marks = toCodeMirrorMarks(errors, path, text);
    const diags: Diagnostic[] = marks.map((m) => ({
      from: m.from,
      to: m.to,
      severity: m.severity,
      message: m.message,
    }));
    v.dispatch(setDiagnostics(v.state, diags));
  }, [errors, path, identity, doc]);

  return <div ref={host} className="cm-host" />;
}

/** Only a read-only tree takes the text field away. The other refusals are passing
 *  states, and taking it away would drop the focus and close a phone's keyboard. */
function accessExtension(access: DocumentAccess): Extension {
  return [
    EditorState.readOnly.of(access !== "edit"),
    EditorView.editable.of(access !== "read-only"),
    // Without a text field there is nothing to focus, and Copy needs the focus.
    access === "read-only" ? EditorView.contentAttributes.of({ tabindex: "0" }) : [],
  ];
}

export default CodeMirrorView;

// The row above the text (EDITOR_TEXT_EDITING_SPEC §3): Undo, Redo, what the features add,
// and More. It acts only through `DocumentCommands`, which looks at the document again when
// a command runs, so a control that shows an old state can do nothing wrong.

import { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import { Ellipsis, Redo2, Undo2 } from 'lucide-react';
import { baseName } from '../../core/baseName';
import { sameDocument, type DocumentIdentity } from '../../core/documentIdentity';
import { historyRefusal, shortcut } from '../../core/toolbar';
import type { DocumentCommands } from '../../editor/documentCommands';
import type { OpenFile } from '../duplicate/copyPort';
import { useDuplicateFeature } from '../duplicate/useDuplicateFeature';
import { useFindFeature } from '../find/useFindFeature';
import type { MenuEntry, ToolbarHost } from './feature';
import type { Notice } from './NoticeSheet';
import { APPLE } from './platform';
import { ToolButton } from './ToolButton';
import { ToolMenu } from './ToolMenu';
import { useCompactRow } from './useCompactRow';
import { useLiveStatus } from './useLiveStatus';
import { useNotice } from './useNotice';
import './toolbar.css';

const HISTORY = {
  undo: { label: 'Undo', keys: shortcut('Z', APPLE), done: 'Undone', Icon: Undo2 },
  redo: { label: 'Redo', keys: shortcut(APPLE ? 'Shift+Z' : 'Y', APPLE), done: 'Redone', Icon: Redo2 },
};

export interface EditorToolbarProps {
  commands: DocumentCommands;
  path: string;
  file: OpenFile;
  /** What is said above the toolbar, for a pane that is too low for that. */
  notice?: Notice | null;
}

export function EditorToolbar({ commands, path, file, notice = null }: EditorToolbarProps) {
  const snapshot = useSyncExternalStore(commands.subscribe, commands.getSnapshot);
  const { announce, region } = useLiveStatus();
  const more = useRef<HTMLButtonElement>(null);
  const focusMore = useCallback(() => more.current?.focus(), []);
  const compactRow = useCompactRow();
  // The document the menu is open for. Another one closes it.
  const [menuFor, setMenuFor] = useState<DocumentIdentity | null>(null);
  const menuOpen = menuFor !== null && snapshot !== null && sameDocument(menuFor, snapshot.token);
  // For good: it must not open by itself when that document comes back.
  if (menuFor && !menuOpen) setMenuFor(null);

  const folded = useNotice(notice, snapshot?.token ?? null, commands);

  const historyEntry = (verb: 'undo' | 'redo'): MenuEntry => {
    const { label, keys, done } = HISTORY[verb];
    const refusal = snapshot && historyRefusal(verb, snapshot);
    return {
      label,
      shortcut: keys,
      refusal,
      run: (document) => announce(refusal ?? (commands[verb](document) ? done : `Can’t ${verb} right now`)),
    };
  };
  const history = { undo: historyEntry('undo'), redo: historyEntry('redo') };

  const host: ToolbarHost = {
    commands,
    snapshot,
    path,
    file,
    announce,
    history: [history.undo, history.redo],
    notice: folded.button,
    focusMore,
  };
  const find = useFindFeature(host);
  const duplicate = useDuplicateFeature(host);

  const selectAll: MenuEntry = {
    label: 'Select all',
    shortcut: shortcut('A', APPLE),
    run: (document) => {
      // The text gets the focus, so that Copy, Cut and the system's own menu act on it.
      if (commands.selectAll(document) && commands.focus(document)) announce('All text selected');
    },
  };

  const historyButton = (verb: 'undo' | 'redo', document: DocumentIdentity) => {
    const { Icon } = HISTORY[verb];
    const { run, ...entry } = history[verb];
    return (
      <ToolButton
        icon={<Icon className="ed-tool-turn" size={18} aria-hidden />}
        {...entry}
        onPress={() => run(document)}
      />
    );
  };

  return (
    <div className="ed-toolbar">
      {find?.bar ??
        // While the next file loads the row is empty but keeps its height, so that the text
        // does not jump.
        (snapshot && (
          <div className="ed-tools" role="group" aria-label="Editing" ref={compactRow}>
            <div>
              {historyButton('undo', snapshot.token)}
              {historyButton('redo', snapshot.token)}
            </div>
            {/* Always there: a group that comes later is not measured. */}
            <div
              onBlur={({ target, relatedTarget }) => {
                // A pane that grows hides it, and the browser takes the focus off it.
                if (!relatedTarget && target.getClientRects().length === 0) commands.focus(snapshot.token);
              }}
            >
              {folded.button}
            </div>
            <div>
              {find?.controls}
              {duplicate?.controls}
              <ToolButton
                ref={more}
                icon={<Ellipsis size={18} aria-hidden />}
                label="More"
                opens="dialog"
                expanded={menuOpen}
                onPress={() => {
                  // Safari does not focus a button that is clicked, and the menu gives the
                  // focus back to what had it.
                  focusMore();
                  setMenuFor(snapshot.token);
                }}
              />
            </div>
          </div>
        ))}
      {menuOpen && (
        <ToolMenu
          label="More"
          anchor={more}
          entries={[...(find?.entries ?? []), selectAll]}
          file={{ name: baseName(path), entries: duplicate?.entries ?? [] }}
          onPick={(entry) => entry.run(menuFor)}
          onClose={() => setMenuFor(null)}
        />
      )}
      {folded.sheet}
      {find?.dialog}
      {duplicate?.dialog}
      {region}
    </div>
  );
}

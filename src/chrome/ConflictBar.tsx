// The §6 blocking conflict surface. When an external write lands on a file the
// user has uncommitted edits in, the buffer is NOT modified and save is blocked;
// this bar offers the only ways out — keep mine / take theirs / show diff. The
// user's keystrokes are never touched (the editor anchors "Save to GitHub", so a
// silent byte-substitution into the about-to-be-saved buffer is a code-integrity
// vector — spec §6 / threat M6).
// In a low pane the stylesheet hides it, and a button in the toolbar has the same (IR-277).

import { useState } from 'react';
import { AlertTriangle, Check, Download, GitCompare } from 'lucide-react';
import { baseName } from '../core/baseName';
import { ConflictDiff, type ConflictDiffProps } from './ConflictDiff';

export interface ConflictBarProps extends ConflictDiffProps {
  path: string;
  onKeepMine: () => void;
  onTakeTheirs: () => void;
}

const CONFLICT_TEXT = 'changed on disk while you were editing. Saving is blocked until you choose.';

export function ConflictBar({ path, mine, theirs, onKeepMine, onTakeTheirs }: ConflictBarProps) {
  const [showDiff, setShowDiff] = useState(false);
  return (
    <>
      {/* Not the text below, which a low pane hides: it would be read again with every phone
          keyboard that closes. That one is for the eyes only. */}
      <div className="ed-visually-hidden" role="alert">
        {baseName(path)} {CONFLICT_TEXT}
      </div>
      <div className="conflict" role="group" aria-label="File changed on disk">
        <div className="conflict-row">
          <span className="conflict-msg" aria-hidden>
            <AlertTriangle size={14} />
            <strong>{baseName(path)}</strong> {CONFLICT_TEXT}
          </span>
          <div className="conflict-actions">
            <button type="button" className="btn" onClick={onKeepMine}>
              <Check size={13} /> Keep mine
            </button>
            <button type="button" className="btn" onClick={onTakeTheirs}>
              <Download size={13} /> Take theirs
            </button>
            <button type="button" className="btn ghost" onClick={() => setShowDiff((v) => !v)}>
              <GitCompare size={13} /> {showDiff ? 'Hide diff' : 'Show diff'}
            </button>
          </div>
        </div>
        {showDiff && <ConflictDiff mine={mine} theirs={theirs} />}
      </div>
    </>
  );
}

export default ConflictBar;

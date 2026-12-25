export interface ConflictDiffProps {
  /** The user's current (unsaved) buffer. */
  mine: string;
  /** The external bytes now on disk. */
  theirs: string;
}

export function ConflictDiff({ mine, theirs }: ConflictDiffProps) {
  return (
    <div className="conflict-diff">
      <div className="diff-col">
        <div className="diff-head">Mine (unsaved)</div>
        <pre>{mine}</pre>
      </div>
      <div className="diff-col">
        <div className="diff-head">Theirs (on disk)</div>
        <pre>{theirs}</pre>
      </div>
    </div>
  );
}

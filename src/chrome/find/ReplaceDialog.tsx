// "Replace 7 matches in fr.json?" (EDITOR_TEXT_EDITING_SPEC §4). It shows what the preview says
// and nothing else, so what is confirmed is what will change. A native modal `<dialog>`, for its
// focus trap, its Escape key, and the focus it gives back.

import { useId, useLayoutEffect, useRef } from 'react';
import type { DocumentAccess } from '../../core/documentIdentity';
import { matchCount, replaceVerb, staleReason } from '../../core/replaceStatus';
import type { Question } from '../../editor/search/replacer';
import './replace.css';

export interface ReplaceDialogProps {
  question: Question;
  /** Of the document as it is now. */
  access: DocumentAccess;
  file: string;
  /** Whether the file has keys that a match may be part of. */
  structured: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export function ReplaceDialog({ question, access, file, structured, onConfirm, onClose }: ReplaceDialogProps) {
  const { preview, kept, stale } = question;
  const { excerpt, inputs, ranges } = preview;
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [titleId, detailsId] = [useId(), useId()];
  const verb = replaceVerb(inputs.replacement).now;
  const count = matchCount(ranges.length);

  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    // The title stays in sight, however low the pane is.
    cancel.current!.focus({ preventScroll: true });
    // Before the element goes away: only a dialog that closes gives the focus back.
    return () => element.close();
  }, []);

  const line = (changed: string, Mark: 'del' | 'ins') => (
    <dd className="ed-ask-line" dir="auto">
      {excerpt.cutBefore && '…'}
      {excerpt.lead}
      {changed && <Mark>{changed}</Mark>}
      {excerpt.trail}
      {excerpt.cutAfter && '…'}
    </dd>
  );

  return (
    <dialog
      ref={dialog}
      className="ed-ask"
      aria-labelledby={titleId}
      aria-describedby={detailsId}
      // Enter held down on the button that opened this must not press the ones in here.
      onKeyDown={(e) => e.key === 'Enter' && e.repeat && e.preventDefault()}
      onClose={() => !dialog.current?.open && onClose()}
    >
      <h2 id={titleId}>
        {verb} {count} in <bdi>{file}</bdi>?
      </h2>
      <div id={detailsId}>
        {structured && (
          <p className="ed-ask-warning">
            Includes keys and placeholders. To choose, cancel and go through the matches one by one.
          </p>
        )}
        <dl>
          <dt>Find</dt>
          <dd dir="auto">{inputs.query}</dd>
          <dt>Replace with</dt>
          <dd dir="auto">{inputs.replacement || <em>nothing</em>}</dd>
          <dt>Before</dt>
          {line(excerpt.match, 'del')}
          <dt>After</dt>
          {line(excerpt.replacement, 'ins')}
        </dl>
        {kept > 0 && <p>{matchCount(kept)} more already {kept === 1 ? 'reads' : 'read'} like that.</p>}
      </div>
      <div className="ed-ask-actions">
        <p className="ed-ask-stale" role="alert">
          {stale && staleReason(access)}
        </p>
        <button type="button" className="btn" ref={cancel} onClick={onClose}>
          Cancel
        </button>
        {/* `aria-disabled`, because a button that is really disabled drops the focus. */}
        <button
          type="button"
          className="btn primary"
          aria-disabled={stale}
          // Not the second click of a double click on what opened this.
          onClick={(e) => e.detail < 2 && onConfirm()}
        >
          {verb} {count}
        </button>
      </div>
    </dialog>
  );
}

// "Duplicate file…" (EDITOR_TEXT_EDITING_SPEC §5): name the copy, create it, and open it only
// when asked to. Mount it to open it. It needs no SDK: the host is behind `port`.
//
// A native modal `<dialog>`, for its focus trap, its Escape key, and the focus it gives back.

import { useEffect, useId, useRef, type SyntheticEvent } from 'react';
import { baseName } from '../../core/baseName';
import { enteredName, folderOf, nameProblem, siblingPath, stemLength, suggestCopyName } from '../../core/copyName';
import type { CopyPort, CopySource, DuplicateState, DuplicateStep, OpenResult, Refusal } from '../../core/duplicate';
import { useModal } from '../useModal';
import { useDuplicate } from './useDuplicate';
import './duplicate.css';

export interface DuplicateDialogProps {
  /** The open file, as it is now. A new `token` while naming asks the user to look again. */
  source: CopySource;
  /** Names in the source's folder, as far as known, so that the suggestion is a free one. */
  siblings?: readonly string[];
  port: CopyPort;
  onClose: () => void;
}

const REFUSALS: Record<Refusal['reason'], string> = {
  exists: 'That name is already used in this folder.',
  'invalid-name': 'That name can’t be used here.',
  limit: 'The file is too large to copy.',
  denied: 'You can’t add files to this folder.',
  unsupported: 'Files can’t be duplicated here.',
  stale: 'The file changed before the copy was made.',
  failed: 'The copy could not be saved.',
};

// The host is released separately, so it can know a reason that is not listed here.
const refusalText = ({ reason, message, limit }: Refusal): string =>
  [REFUSALS[reason] ?? REFUSALS.failed, limit && `The limit is ${limit}.`, message].filter(Boolean).join(' ');

const NOT_OPENED: Record<Exclude<OpenResult['status'], 'opened'>, string> = {
  'source-changed': 'The original changed while it was being saved. You can open the copy again.',
  'target-changed': 'The copy was changed or removed in the meantime, so it was not opened.',
  failed: 'The copy was not opened.',
  unknown: 'There was no answer. The editor may still switch to the copy.',
};

export function DuplicateDialog({ source, siblings = [], port, onClose }: DuplicateDialogProps) {
  const flow = useDuplicate(source, siblings, port);
  const { step } = flow.state;
  const dialog = useRef<HTMLDialogElement>(null);
  const modal = useModal(dialog, onClose);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();

  // Never to a button: the second Enter of a double press would act on it.
  const { at } = step;
  // Until the host answers there is nothing to cancel, and the open file must stay as it is.
  // The wait has an end.
  const busy = at === 'creating' || (step.at === 'created' && step.opening);
  useEffect(() => {
    if (at === 'unknown' || at === 'created') heading.current?.focus();
  }, [at]);
  useEffect(() => {
    if (at === 'opened') onClose();
  }, [at, onClose]);

  return (
    <dialog
      ref={dialog}
      {...modal}
      className="dup"
      aria-labelledby={titleId}
      onCancel={(e) => busy && e.preventDefault()}
      onClose={() => {
        // Chromium closes it all the same when Escape is pressed often enough.
        if (busy && !dialog.current?.open) dialog.current?.showModal();
        else modal.onClose();
      }}
    >
      <h2 id={titleId} ref={heading} tabIndex={-1}>
        {titleOf(step)}
      </h2>
      {(at === 'naming' || at === 'creating') && <NameForm source={source} flow={flow} onCancel={onClose} />}
      {at === 'unknown' && (
        <>
          <p>
            There was no answer about <Path>{step.path}</Path>. It may have been created. Look for it in Files before
            you try again.
          </p>
          <p role="status">{step.checking ? 'Checking…' : 'Still no answer.'}</p>
          <div className="dup-actions">
            <button type="button" className="btn" onClick={onClose}>
              Close
            </button>
            <button type="button" className="btn primary" aria-disabled={step.checking} onClick={flow.check}>
              Check again
            </button>
          </div>
        </>
      )}
      {step.at === 'created' && <Created step={step} from={flow.state.from} source={source} onOpen={flow.open} onClose={onClose} />}
    </dialog>
  );
}

const titleOf = (step: DuplicateStep) => {
  if (step.at === 'unknown') return 'Copy status unknown';
  if (step.at === 'created') return <>Created <Path>{step.copy.path.replace(/^\/+/, '')}</Path></>;
  return 'Duplicate file';
};

/** A path keeps its order of folders inside right-to-left text, and may break anywhere. */
const Path = ({ children }: { children: string }) => <bdi className="dup-path">{children}</bdi>;

interface NameFormProps {
  source: CopySource;
  flow: { state: DuplicateState; submit(): void; rename(name: string): void; review(): void };
  onCancel: () => void;
}

function NameForm({ source, flow, onCancel }: NameFormProps) {
  const { state } = flow;
  const { step, name: text } = state;
  const field = useRef<HTMLInputElement>(null);
  const [fieldId, helpId, problemId] = [useId(), useId(), useId()];
  const name = enteredName(text);
  const creating = step.at === 'creating';
  const refusal = step.at === 'naming' ? step.refusal : null;
  const problem = nameProblem(name) ?? (refusal && refusalText(refusal));
  const aboutName = nameProblem(name) !== null || refusal?.reason === 'exists' || refusal?.reason === 'invalid-name';
  const mustReview = !creating && state.reviewed !== source.token;
  const suggestion = refusal?.reason === 'exists' ? suggestCopyName(name, state.taken) : null;

  const selectStem = () => {
    const input = field.current!;
    input.focus();
    input.setSelectionRange(0, stemLength(input.value));
  };
  // After the dialog has opened, which is when the field can take the focus.
  useEffect(selectStem, []);
  // The refused name stays, ready to be changed.
  useEffect(() => {
    if (refusal) selectStem();
  }, [refusal]);

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    if (nameProblem(name)) field.current?.focus();
    else flow.submit();
  };

  return (
    <form onSubmit={submit} aria-busy={creating}>
      <label htmlFor={fieldId}>Name of the copy</label>
      <input
        id={fieldId}
        ref={field}
        value={text}
        readOnly={creating}
        onChange={(e) => flow.rename(e.target.value)}
        aria-invalid={aboutName}
        aria-describedby={problem ? `${problemId} ${helpId}` : helpId}
        dir="auto"
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="done"
      />
      <p id={problemId} className="dup-problem" role="alert">
        {problem}
      </p>
      {suggestion && (
        <button
          type="button"
          className="btn dup-wide"
          onClick={() => {
            flow.rename(suggestion);
            // This button goes away, and would take the focus with it.
            field.current?.focus();
          }}
        >
          Use “{suggestion}”
        </button>
      )}
      <p id={helpId} className="dup-help">
        In {folderOf(source.path) ? <Path>{folderOf(source.path)}</Path> : 'the top folder'}. Copies the current text,
        including unsaved edits.
      </p>
      {mustReview && (
        <div className="dup-review" role="alert">
          <p>
            The open file, <Path>{baseName(source.path)}</Path>, changed while you were naming the copy. Check that it is
            what you want to copy.
          </p>
          <button
            type="button"
            className="btn dup-wide"
            onClick={() => {
              flow.review();
              field.current?.focus();
            }}
          >
            Copy it as it is now
          </button>
        </div>
      )}
      <p className="dup-help" role="status">
        {creating && (
          <>
            Creating <Path>{siblingPath(source.path, name)}</Path>
          </>
        )}
      </p>
      {/* `aria-disabled`, because a button that is really disabled drops the focus. */}
      <div className="dup-actions">
        <button type="button" className="btn" aria-disabled={creating} onClick={() => !creating && onCancel()}>
          Cancel
        </button>
        <button
          type="submit"
          className="btn primary"
          aria-disabled={creating || mustReview}
          // Not the second click of a double click on a button above, which goes away and
          // lets this one move up.
          onClick={(e) => e.detail > 1 && e.preventDefault()}
        >
          {creating ? 'Creating copy…' : 'Create copy'}
        </button>
      </div>
    </form>
  );
}

interface CreatedProps {
  step: Extract<DuplicateStep, { at: 'created' }>;
  /** The file that was copied. */
  from: string | null;
  source: CopySource;
  onOpen: () => void;
  onClose: () => void;
}

function Created({ step: { opening, notOpened }, from, source, onOpen, onClose }: CreatedProps) {
  // Also for a moment when the copy opens: the editor hears of its new file first.
  const elsewhere = !opening && source.path !== from;
  const message = notOpened?.status === 'failed' ? notOpened.message : undefined;
  return (
    <>
      <p>
        {elsewhere ? (
          'Another file is open now. You can open the copy from Files.'
        ) : (
          <>
            You are still editing <Path>{baseName(from ?? source.path)}</Path>.
          </>
        )}
      </p>
      <p className="dup-problem" role="alert">
        {!elsewhere && notOpened && [NOT_OPENED[notOpened.status] ?? NOT_OPENED.failed, message].filter(Boolean).join(' ')}
      </p>
      <div className="dup-actions" aria-busy={opening}>
        <button type="button" className="btn" aria-disabled={opening} onClick={() => !opening && onClose()}>
          Close
        </button>
        {!elsewhere && notOpened?.status !== 'target-changed' && (
          <button
            type="button"
            className="btn primary"
            aria-disabled={opening}
            // Not the second click of a double click on "Create copy", which was here before.
            onClick={(e) => e.detail < 2 && onOpen()}
          >
            {opening ? 'Opening copy…' : 'Open copy'}
          </button>
        )}
      </div>
    </>
  );
}

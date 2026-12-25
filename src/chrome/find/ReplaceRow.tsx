// The row for replacing, under the query (EDITOR_TEXT_EDITING_SPEC §§3–4), and what the last
// replacement did. Everything it does goes through the `Replacer`.

import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { Undo2, X } from 'lucide-react';
import { replacedLabel, replaceVerb, type ReplaceRefusals } from '../../core/replaceStatus';
import type { Replacer, ReplaceView } from '../../editor/search/replacer';
import { ToolButton } from '../toolbar/ToolButton';
import { useCompactRow } from '../toolbar/useCompactRow';
import './replace.css';

export interface ReplaceRowProps {
  replacer: Replacer;
  view: ReplaceView;
  refusals: ReplaceRefusals;
  /** Ends a word that an input method has open in the query: it is not searched yet. One that is
   *  open in this row counts as it is. */
  endWord: () => void;
}

export function ReplaceRow({ replacer, view, refusals, endWord }: ReplaceRowProps) {
  const { replacement, focused, done } = view;
  const field = useRef<HTMLInputElement>(null);
  const all = useRef<HTMLButtonElement>(null);
  const result = useRef<HTMLDivElement>(null);
  const compactRow = useCompactRow();
  const verb = replaceVerb(replacement).now;

  useLayoutEffect(() => {
    if (!focused) return;
    field.current!.focus();
    field.current!.select();
  }, [focused]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    // This Enter ends a word. Safari sends it as key code 229.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    // One press, one match, however long it is held.
    if (!e.repeat) replacer.replace();
  };

  /** The result goes away when it is used, and would take the focus with it. */
  const leaveResult = () => {
    if (result.current?.contains(document.activeElement)) field.current!.focus();
  };

  return (
    <>
      <div className="ed-with" ref={compactRow}>
        <input
          ref={field}
          className="ed-find-field"
          type="text"
          aria-label="With"
          placeholder="Replace with"
          dir="auto"
          enterKeyHint="go"
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          value={replacement}
          onChange={(e) => replacer.type(e.target.value)}
          onFocus={() => replacer.use('with')}
          onKeyDown={onKeyDown}
        />
        <div>
          <ToolButton
            label={verb === 'Delete' ? 'Delete match' : 'Replace'}
            shortcut="Enter"
            refusal={refusals.one}
            onPress={() => {
              endWord();
              replacer.replace();
            }}
          />
          <div className="ed-with-all">
            <ToolButton
              ref={all}
              label={`${verb} all…`}
              opens="dialog"
              refusal={refusals.all}
              onPress={() => {
                endWord();
                // The dialog gives the focus back to what had it. Safari does not focus a
                // button that is clicked.
                all.current?.focus();
                replacer.ask();
              }}
            />
          </div>
        </div>
      </div>
      {done && (
        <div className="ed-replaced" ref={result}>
          <span>{replacedLabel(done.receipt.inputs.replacement, done.receipt.count, done.last)}</span>
          <ToolButton
            icon={<Undo2 className="ed-tool-turn" size={18} aria-hidden />}
            label="Undo"
            onPress={() => {
              leaveResult();
              replacer.undo();
            }}
          />
          <div data-compact="true">
            <ToolButton
              icon={<X size={18} aria-hidden />}
              label="Dismiss"
              onPress={() => {
                leaveResult();
                replacer.dismiss();
              }}
            />
          </div>
        </div>
      )}
    </>
  );
}

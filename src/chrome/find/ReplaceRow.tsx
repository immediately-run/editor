// The row for replacing, under the query (EDITOR_TEXT_EDITING_SPEC §§3–4), and what the last
// replacement did. Everything it does goes through the `Replacer`.

import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { Undo2, X } from 'lucide-react';
import { replacedLabel, replaceOneLabel, replaceVerb, type ReplaceRefusals } from '../../core/replaceStatus';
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
    if (!e.repeat) replacer.replace();
  };

  return (
    <>
      <div
        className="ed-with"
        ref={compactRow}
        // One press, one match, however long it is held. On a button, each repeat is a click.
        onKeyDown={(e) => e.key === 'Enter' && e.repeat && e.preventDefault()}
      >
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
            label={replaceOneLabel(replacement)}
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
      {done && <Result done={done} replacer={replacer} leave={() => field.current?.focus()} />}
    </>
  );
}

interface ResultProps {
  done: NonNullable<ReplaceView['done']>;
  replacer: Replacer;
  /** Takes the focus. */
  leave: () => void;
}

/** What the last replacement did. It goes away with the next change, from wherever that comes. */
function Result({ done, replacer, leave }: ResultProps) {
  const row = useRef<HTMLDivElement>(null);
  const leaving = useRef(leave);

  useLayoutEffect(() => {
    const element = row.current!;
    const go = leaving.current;
    // Before the element goes away, which would take the focus with it.
    return () => {
      if (element.contains(document.activeElement)) go();
    };
  }, []);

  return (
    <div className="ed-replaced" ref={row}>
      <span>{replacedLabel(done.receipt.inputs.replacement, done.receipt.count, done.last)}</span>
      <ToolButton
        icon={<Undo2 className="ed-tool-turn" size={18} aria-hidden />}
        label="Undo"
        onPress={replacer.undo}
      />
      <div data-compact="true">
        <ToolButton icon={<X size={18} aria-hidden />} label="Dismiss" onPress={replacer.dismiss} />
      </div>
    </div>
  );
}

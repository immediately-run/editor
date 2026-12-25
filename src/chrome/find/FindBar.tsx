// The Find bar (EDITOR_TEXT_EDITING_SPEC §§3–4). The focus stays in the field while the text
// scrolls behind it. Everything it does goes through the `Finder`.

import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Ellipsis, KeyboardOff, X } from 'lucide-react';
import type { DocumentIdentity } from '../../core/documentIdentity';
import { findLabel, findSpoken, moveRefusal } from '../../core/findStatus';
import type { Finder, FindView } from '../../editor/search/finder';
import type { Direction } from '../../editor/search/searchPlace';
import type { MenuEntry } from '../toolbar/feature';
import { APPLE } from '../toolbar/platform';
import { ToolButton } from '../toolbar/ToolButton';
import { ToolMenu } from '../toolbar/ToolMenu';
import { useCompactRow } from '../toolbar/useCompactRow';
import { ReplaceRow } from './ReplaceRow';
import type { ReplaceExtension } from './useReplace';
import { useSettled } from './useSettled';
import './find.css';

export interface FindBarProps {
  finder: Finder;
  find: FindView;
  document: DocumentIdentity;
  /** Undo and Redo, whose place the bar has taken. */
  history: MenuEntry[];
  replace: ReplaceExtension;
  /** The button that stands for a notice while the pane is low. */
  notice: ReactNode;
  announce: (message: string) => void;
  /** `byTouch`: with a finger or pen, so perhaps without a keyboard. */
  onClose: (byTouch: boolean) => void;
}

/** Long enough not to read out a count per keystroke. */
const SPEAK_MS = 400;
const NO_WORDS = 'Segmenter' in Intl ? null : 'This browser can’t tell where words end';

/** Keyboards for another script have another letter on that key, and so has a Mac's while
 *  Option is held. CodeMirror takes it as well. */
const isKey = (letter: 'f' | 'h', { key, keyCode }: KeyboardEvent) =>
  key.toLowerCase() === letter || (keyCode === letter.toUpperCase().charCodeAt(0) && key > '\x7f');

export function FindBar({ finder, find, document, history, replace, notice, announce, onClose }: FindBarProps) {
  const { inputs, opened, moves } = find;
  const { finished, side } = replace;
  const [typed, setTyped] = useState(inputs.query);
  // The document the menu was opened for.
  const [optionsFor, setOptionsFor] = useState<DocumentIdentity | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const options = useRef<HTMLButtonElement>(null);
  const composing = useRef(false);
  const byTouch = useRef(false);
  const compactRow = useCompactRow();

  const status = { ...find, count: find.scan?.matches.length ?? null };
  // A word that an input method has open is not searched yet, so there is no result to show
  // for it. But a move ends the word.
  const searched = typed === inputs.query;
  const label = useSettled(searched ? findLabel(status) : '', find.status !== 'searching');
  const spoken = searched ? findSpoken(status) : null;
  const refusal = searched ? moveRefusal(status) : null;

  // Also when Find is asked for while it is open.
  useLayoutEffect(() => {
    field.current!.focus();
    field.current!.select();
  }, [opened]);

  const said = useRef<unknown[]>([]);
  useEffect(() => {
    if (!spoken) return;
    const timer = setTimeout(() => {
      // An edit of the text that leaves the count as it was is no news.
      const news = [spoken, inputs, moves];
      if (news.every((part, i) => part === said.current[i])) return;
      said.current = news;
      // How many it replaced is the news, not how many that leaves.
      if (finished) return;
      announce(spoken);
    }, SPEAK_MS);
    return () => clearTimeout(timer);
  }, [spoken, inputs, moves, finished, announce]);

  /** A phone's keyboard keeps the word being typed open, and only leaving the field ends it. */
  const endWord = () => {
    if (!composing.current) return;
    const input = field.current!;
    input.blur();
    input.focus();
    finder.search({ query: input.value });
  };

  const move = (direction: Direction) => {
    endWord();
    if (refusal) announce(refusal);
    else finder.move(direction);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    byTouch.current = false;
    // The keys of an input method are its own. Safari sends its last Enter as key code 229.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const command = (APPLE ? e.metaKey : e.ctrlKey) && !e.shiftKey;
    const replaceKey = command && (APPLE ? isKey('f', e) && e.altKey : isKey('h', e) && !e.altKey);
    const findKey = command && !e.altKey && isKey('f', e);
    if (e.key === 'Escape') onClose(false);
    else if (replaceKey) replace.open();
    else if (findKey && replace.side) replace.edit('find');
    else if (findKey) finder.open();
    else if (e.key === 'Enter' && e.target === field.current) move(e.shiftKey ? 'previous' : 'next');
    else return;
    e.preventDefault();
  };

  /** A pane that changes its size hides some buttons, and so does a notice. The browser then takes
   *  the focus off them. Without it, Escape would not close Find any more. */
  const onBlur = ({ target, relatedTarget }: FocusEvent) => {
    if (relatedTarget || target.getClientRects().length > 0) return;
    if (side) replace.edit(side);
    else field.current?.focus();
  };

  const arrow = (direction: Direction) => {
    const Icon = direction === 'next' ? ArrowDown : ArrowUp;
    return (
      <ToolButton
        ref={direction === 'next' ? next : undefined}
        icon={<Icon size={18} aria-hidden />}
        label={direction === 'next' ? 'Next match' : 'Previous match'}
        shortcut={direction === 'next' ? 'Enter' : 'Shift+Enter'}
        refusal={refusal}
        onPress={() => move(direction)}
      />
    );
  };

  return (
    <>
      <div
        className="ed-find"
        role="search"
        aria-label="Find in file"
        data-side={replace.side}
        data-notice={notice ? '' : undefined}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        onPointerDown={(e) => {
          byTouch.current = e.pointerType !== 'mouse';
        }}
      >
        <div className="ed-find-row" ref={compactRow}>
          <input
            ref={field}
            className="ed-find-field"
            type="text"
            aria-label="Find"
            placeholder="Find"
            dir="auto"
            enterKeyHint="next"
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              if (!composing.current) finder.search({ query: e.target.value });
            }}
            onFocus={() => replace.use('find')}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={(e) => {
              composing.current = false;
              finder.search({ query: e.currentTarget.value });
            }}
          />
          <span className="ed-find-count">{label}</span>
          {replace.side && (
            <div className="ed-find-switch">
              <ToolButton
                label={replace.side === 'find' ? 'With' : 'Find'}
                onPress={() => replace.edit(replace.side === 'find' ? 'with' : 'find')}
              />
            </div>
          )}
          <div data-compact="true">
            <div className="ed-find-previous">{arrow('previous')}</div>
            {arrow('next')}
          </div>
          <div data-compact="true" className="ed-find-keyboard">
            <ToolButton
              icon={<KeyboardOff size={18} aria-hidden />}
              label="Hide keyboard"
              onPress={() => next.current?.focus()}
            />
          </div>
          <div>{notice}</div>
          <div>
            <ToolButton
              ref={options}
              icon={<Ellipsis size={18} aria-hidden />}
              label="Options"
              opens="dialog"
              expanded={optionsFor !== null}
              onPress={() => {
                // The menu gives the focus back to what had it. Safari does not focus a
                // button that is clicked.
                options.current?.focus();
                setOptionsFor(document);
              }}
            />
            <ToolButton icon={<X size={18} aria-hidden />} label="Done" onPress={() => onClose(byTouch.current)} />
          </div>
        </div>
        {replace.row && <ReplaceRow {...replace.row} endWord={endWord} />}
      </div>
      {optionsFor && (
        <ToolMenu
          label="Options"
          anchor={options}
          entries={[
            ...replace.entries,
            ...(replace.side || notice
              ? [
                  {
                    label: 'Previous match',
                    shortcut: 'Shift+Enter',
                    refusal,
                    standIn: 'small' as const,
                    run: () => move('previous'),
                  },
                ]
              : []),
            {
              label: 'Match case',
              checked: inputs.matchCase,
              run: () => finder.search({ matchCase: !inputs.matchCase }),
            },
            {
              label: 'Whole word',
              checked: inputs.wholeWord,
              refusal: NO_WORDS,
              run: () => (NO_WORDS ? announce(NO_WORDS) : finder.search({ wholeWord: !inputs.wholeWord })),
            },
            ...history,
          ]}
          onPick={(entry) => entry.run(optionsFor)}
          onClose={() => setOptionsFor(null)}
        />
      )}
    </>
  );
}

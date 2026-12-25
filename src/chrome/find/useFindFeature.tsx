// Find in the toolbar: its button, its entry in More, and the bar that takes the place of
// the row while it is open.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Search } from 'lucide-react';
import { shortcut } from '../../core/toolbar';
import { Finder } from '../../editor/search/finder';
import type { FeatureHook } from '../toolbar/feature';
import { APPLE } from '../toolbar/platform';
import { ToolButton } from '../toolbar/ToolButton';
import { FindBar } from './FindBar';
import { useReplace } from './useReplace';

const KEYS = shortcut('F', APPLE);

export const useFindFeature: FeatureHook = (host) => {
  const { commands, snapshot } = host;
  const [finder] = useState(() => new Finder(commands));
  useEffect(() => finder.connect(), [finder]);
  const find = useSyncExternalStore(finder.subscribe, finder.getView);
  const replace = useReplace({ ...host, finder, find });

  // A phone's keyboard opens and closes, and the phone turns.
  useEffect(() => {
    window.addEventListener('resize', finder.show);
    return () => window.removeEventListener('resize', finder.show);
  }, [finder]);

  // The button is not there yet when the bar closes.
  const focusButton = useRef(false);
  const button = useCallback((element: HTMLButtonElement | null) => {
    if (!element || !focusButton.current) return;
    focusButton.current = false;
    element.focus();
  }, []);

  const close = (byTouch: boolean) => {
    finder.close();
    // In the text, the focus would open a phone's keyboard again.
    if (byTouch) focusButton.current = true;
    else if (snapshot) commands.focus(snapshot.token);
  };

  return {
    controls: (
      <ToolButton
        ref={button}
        icon={<Search size={18} aria-hidden />}
        label="Find"
        shortcut={KEYS}
        onPress={finder.open}
      />
    ),
    entries: [{ label: 'Find in file', shortcut: KEYS, run: finder.open }],
    bar: find && snapshot && (
      <FindBar
        finder={finder}
        find={find}
        document={snapshot.token}
        history={host.history}
        replace={replace}
        announce={host.announce}
        onClose={close}
      />
    ),
    dialog: replace?.dialog,
  };
};

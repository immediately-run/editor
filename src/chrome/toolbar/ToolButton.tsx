import type { ReactNode, Ref } from 'react';

export interface ToolButtonProps {
  icon?: ReactNode;
  /** The name. Seen where the row has room, and always read. */
  label: string;
  shortcut?: string;
  /** Why it does nothing now. It keeps its place and can still be focused and asked. */
  refusal?: string | null;
  onPress: () => void;
  /** For a control that opens something; the others leave the focus, and with it a phone's
   *  keyboard and the selection handles, where they are. */
  opens?: 'dialog';
  /** Leaves the focus as well, although it opens something: that gives the focus back. */
  keepsFocus?: boolean;
  expanded?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

export function ToolButton({ icon, label, shortcut, refusal, onPress, opens, keepsFocus, expanded, ref }: ToolButtonProps) {
  return (
    <button
      type="button"
      ref={ref}
      className="ed-tool"
      title={refusal ?? (shortcut ? `${label} (${shortcut})` : label)}
      aria-disabled={!!refusal}
      aria-haspopup={opens}
      aria-expanded={expanded}
      onMouseDown={(e) => (!opens || keepsFocus) && e.preventDefault()}
      onClick={onPress}
    >
      {icon}
      <span className="ed-tool-label">{label}</span>
    </button>
  );
}

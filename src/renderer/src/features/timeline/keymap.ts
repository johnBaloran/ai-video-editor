/**
 * Timeline keyboard shortcuts as a pure mapping (unit-tested). Used by the timeline and by the
 * viewer's Timeline tab, so the same keys work wherever the sequence has focus.
 */
export type TimelineAction =
  | { readonly type: 'playPause' }
  | { readonly type: 'play' }
  | { readonly type: 'pause' }
  | { readonly type: 'step'; readonly frames: number }
  | { readonly type: 'toStart' }
  | { readonly type: 'toEnd' }
  | { readonly type: 'previousEdit' }
  | { readonly type: 'nextEdit' }
  | { readonly type: 'split' }
  | { readonly type: 'copy' }
  | { readonly type: 'paste' }
  /** Switch between the select tool and the blade (click a clip to cut it there). */
  | { readonly type: 'tool'; readonly tool: 'select' | 'blade' }
  | { readonly type: 'delete'; readonly ripple: boolean }
  | { readonly type: 'nudge'; readonly frames: number }
  | { readonly type: 'selectAll' }
  | { readonly type: 'deselect' }
  | { readonly type: 'toggleSnapping' }
  | { readonly type: 'zoom'; readonly factor: number }
  | { readonly type: 'fit' }
  | { readonly type: 'placeSource'; readonly mode: 'insert' | 'overwrite' }
  | { readonly type: 'addMarker'; readonly range: boolean }
  | { readonly type: 'previousMarker' }
  | { readonly type: 'nextMarker' }
  | { readonly type: 'fillSlots' }
  /** Move the cut at the playhead (on the selected clip's track) by `frames`. */
  | { readonly type: 'roll'; readonly frames: number }
  /** Play a different part of the selected clip's footage, `frames` later or earlier. */
  | { readonly type: 'slip'; readonly frames: number };

export interface KeyInput {
  readonly key: string;
  readonly meta: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
}

export function keyInput(event: {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}): KeyInput {
  return {
    key: event.key,
    meta: event.metaKey || event.ctrlKey,
    shift: event.shiftKey,
    alt: event.altKey,
  };
}

function arrow(input: KeyInput, direction: 1 | -1): TimelineAction {
  const frames = (input.shift ? 10 : 1) * direction;
  return input.alt ? { type: 'nudge', frames } : { type: 'step', frames };
}

export function timelineAction(input: KeyInput): TimelineAction | null {
  const key = input.key.length === 1 ? input.key.toLowerCase() : input.key;
  if (input.meta) {
    switch (key) {
      case 'k':
      case 'b':
        return { type: 'split' };
      case 'a':
        return { type: 'selectAll' };
      case 'c':
        return { type: 'copy' };
      case 'v':
        return { type: 'paste' };
      default:
        return null;
    }
  }
  switch (key) {
    case ' ':
      return { type: 'playPause' };
    case 'l':
      return { type: 'play' };
    case 'k':
      return { type: 'pause' };
    case 'ArrowLeft':
      return arrow(input, -1);
    case 'ArrowRight':
      return arrow(input, 1);
    case 'ArrowUp':
      return input.alt ? { type: 'previousMarker' } : { type: 'previousEdit' };
    case 'ArrowDown':
      return input.alt ? { type: 'nextMarker' } : { type: 'nextEdit' };
    case 'm':
      return { type: 'addMarker', range: input.shift };
    case '[':
      return { type: 'roll', frames: -1 };
    case ']':
      return { type: 'roll', frames: 1 };
    case '{':
      return { type: 'slip', frames: -1 };
    case '}':
      return { type: 'slip', frames: 1 };
    case 'Home':
      return { type: 'toStart' };
    case 'End':
      return { type: 'toEnd' };
    case 'Backspace':
    case 'Delete':
      return { type: 'delete', ripple: input.shift };
    case 'Escape':
      return { type: 'deselect' };
    case 's':
      return { type: 'toggleSnapping' };
    case 'b':
      return { type: 'tool', tool: 'blade' };
    case 'v':
      return { type: 'tool', tool: 'select' };
    case '=':
    case '+':
      return { type: 'zoom', factor: 1.5 };
    case '-':
      return { type: 'zoom', factor: 1 / 1.5 };
    case '\\':
      return { type: 'fit' };
    case ',':
      return { type: 'placeSource', mode: 'insert' };
    case '.':
      return { type: 'placeSource', mode: 'overwrite' };
    default:
      return null;
  }
}

/** For the shortcuts list in the timeline toolbar. */
export const SHORTCUTS: readonly { readonly keys: string; readonly action: string }[] = [
  { keys: 'Space / L / K', action: 'Play–pause / play / pause' },
  { keys: '← →', action: 'Step one frame (⇧ ten)' },
  { keys: '↑ ↓', action: 'Previous / next edit point' },
  { keys: 'Home / End', action: 'Start / end of sequence' },
  { keys: '⌘K or ⌘B', action: 'Split at playhead' },
  { keys: 'B / V', action: 'Blade tool (click a clip to cut it; ⌥ cuts one track) / select tool' },
  { keys: '⌘C / ⌘V', action: 'Copy clips / paste them at the playhead' },
  { keys: 'Right-click', action: 'Clip, track and media actions' },
  { keys: 'Delete', action: 'Delete selected clips (or the selected marker)' },
  { keys: '⇧Delete', action: 'Ripple delete selected clips' },
  { keys: '⌥← ⌥→', action: 'Nudge selected clips one frame (⇧ ten)' },
  { keys: 'M / ⇧M', action: 'Add marker / range marker over selected clips' },
  { keys: '⌥↑ ⌥↓', action: 'Previous / next marker' },
  { keys: '⌘A / Esc', action: 'Select all / deselect clips' },
  { keys: 'S', action: 'Snapping on/off' },
  { keys: '= − \\', action: 'Zoom in / out / to fit' },
  { keys: 'I / O', action: 'Mark in / out (Source viewer; ⌥ clears)' },
  { keys: ', / .', action: 'Insert / overwrite source at playhead' },
  { keys: '⌥-drag edge', action: 'Ripple trim' },
  { keys: '[ / ]', action: 'Roll the cut at the playhead one frame' },
  { keys: '{ / }', action: 'Slip the selected clip one frame' },
  { keys: '⇧-drag edge', action: 'Roll the cut (both clips, same total length)' },
  { keys: '⌥-drag clip', action: 'Slip (same place and length, different footage)' },
  { keys: '⌘-drop', action: 'Insert (instead of overwrite)' },
];

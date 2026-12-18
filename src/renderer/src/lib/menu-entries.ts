/**
 * Right-click menu entries: each carries the action to run; only labels and ids go to main, which
 * shows the menu natively and answers with the chosen id. Pure, so menus can be unit-tested.
 */
import type { ContextMenuEntry, ContextMenuItem } from '../../../shared/context-menu';

export interface MenuItem<A> {
  readonly kind: 'item';
  readonly label: string;
  readonly action: A;
  /** The shortcut that does the same, as an Electron accelerator (shown, not registered). */
  readonly shortcut?: string;
  /** Why it can't be used right now; absent when it can. */
  readonly disabled?: string;
  /** For toggles: whether it's on. */
  readonly checked?: boolean;
}

export type MenuEntry<A> =
  | MenuItem<A>
  | { readonly kind: 'separator' }
  | {
      readonly kind: 'submenu';
      readonly label: string;
      readonly items: readonly (MenuItem<A> | { readonly kind: 'separator' })[];
    };

export const SEPARATOR = { kind: 'separator' } as const;

export function item<A>(
  label: string,
  action: A,
  options: { shortcut?: string; disabled?: string | null; checked?: boolean } = {},
): MenuItem<A> {
  return {
    kind: 'item',
    label,
    action,
    ...(options.shortcut === undefined ? {} : { shortcut: options.shortcut }),
    ...(options.disabled === undefined || options.disabled === null
      ? {}
      : { disabled: options.disabled }),
    ...(options.checked === undefined ? {} : { checked: options.checked }),
  };
}

/** The menu as sent to main (ids are positions), and the action behind each id. */
export function toWire<A>(entries: readonly MenuEntry<A>[]): {
  readonly items: ContextMenuEntry[];
  readonly actions: ReadonlyMap<string, A>;
} {
  const actions = new Map<string, A>();
  const wire = (entry: MenuItem<A>, id: string): ContextMenuItem => {
    actions.set(id, entry.action);
    return {
      kind: 'item',
      id,
      label: entry.label,
      accelerator: entry.shortcut ?? null,
      disabledReason: entry.disabled ?? null,
      checked: entry.checked ?? null,
    };
  };
  const items = entries.map((entry, index): ContextMenuEntry => {
    switch (entry.kind) {
      case 'separator':
        return SEPARATOR;
      case 'item':
        return wire(entry, String(index));
      case 'submenu':
        return {
          kind: 'submenu',
          label: entry.label,
          items: entry.items.map((child, childIndex) =>
            child.kind === 'separator'
              ? SEPARATOR
              : wire(child, `${String(index)}.${String(childIndex)}`),
          ),
        };
    }
  });
  return { items, actions };
}

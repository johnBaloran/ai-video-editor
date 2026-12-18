/** Shows right-click menus (through main, as native macOS menus). */
import { call } from '../state/store';
import { toWire } from './menu-entries';
import type { MenuEntry } from './menu-entries';

/** Shows the menu at the pointer; resolves with the chosen action, or null when dismissed. */
export async function showMenu<A>(entries: readonly MenuEntry<A>[]): Promise<A | null> {
  if (entries.length === 0) {
    return null;
  }
  const { items, actions } = toWire(entries);
  const result = await call('menu:context', { items });
  return result.ok && result.value.chosen !== null
    ? (actions.get(result.value.chosen) ?? null)
    : null;
}

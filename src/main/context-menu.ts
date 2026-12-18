import { BrowserWindow, Menu } from 'electron';
import type { MenuItemConstructorOptions, WebContents } from 'electron';

import type { ContextMenuEntry, ContextMenuItem } from '../shared/context-menu';

/**
 * Time to wait after the menu closes for a click to arrive: on macOS the close callback can run
 * before the chosen item's click handler.
 */
const CLICK_GRACE_MS = 100;

function itemOptions(
  item: ContextMenuItem,
  choose: (id: string) => void,
): MenuItemConstructorOptions {
  return {
    label: item.label,
    ...(item.accelerator === null
      ? {}
      : // Shown beside the item only: the renderer's own key handling does the work.
        { accelerator: item.accelerator, registerAccelerator: false }),
    enabled: item.disabledReason === null,
    ...(item.disabledReason === null ? {} : { toolTip: item.disabledReason }),
    ...(item.checked === null ? {} : { type: 'checkbox' as const, checked: item.checked }),
    click: () => {
      choose(item.id);
    },
  };
}

export function contextMenuTemplate(
  entries: readonly ContextMenuEntry[],
  choose: (id: string) => void,
): MenuItemConstructorOptions[] {
  return entries.map((entry): MenuItemConstructorOptions => {
    switch (entry.kind) {
      case 'separator':
        return { type: 'separator' };
      case 'item':
        return itemOptions(entry, choose);
      case 'submenu':
        return {
          label: entry.label,
          submenu: entry.items.map((child): MenuItemConstructorOptions =>
            child.kind === 'separator' ? { type: 'separator' } : itemOptions(child, choose),
          ),
        };
    }
  });
}

/** Shows the menu at the pointer (over the asking window) and resolves with the chosen id, or null. */
export function popupContextMenu(
  sender: WebContents,
  entries: readonly ContextMenuEntry[],
): Promise<string | null> {
  const window = BrowserWindow.fromWebContents(sender);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (id: string | null): void => {
      if (!settled) {
        settled = true;
        resolve(id);
      }
    };
    const menu = Menu.buildFromTemplate(contextMenuTemplate(entries, finish));
    menu.popup({
      ...(window === null ? {} : { window }),
      callback: () => {
        setTimeout(() => {
          finish(null);
        }, CLICK_GRACE_MS);
      },
    });
  });
}

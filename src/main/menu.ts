import { app, Menu } from 'electron';
import type { MenuItemConstructorOptions } from 'electron';

import { APP_NAME } from '../shared/app-info';
import type { MenuAction } from '../shared/ipc';

/**
 * Menu items forward actions to the renderer, which owns the UI flow (dialogs, errors, and
 * deciding whether ⌘Z means "undo text edit" or "undo project edit").
 */
export function installApplicationMenu(send: (action: MenuAction) => void): void {
  const item = (
    id: MenuAction,
    label: string,
    accelerator?: string,
  ): MenuItemConstructorOptions => ({
    id,
    label,
    ...(accelerator === undefined ? {} : { accelerator }),
    click: () => {
      send(id);
    },
  });

  const template: MenuItemConstructorOptions[] = [
    {
      label: APP_NAME,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        item('app.settings', 'Settings…', 'CmdOrCtrl+,'),
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        item('project.new', 'New Project…', 'CmdOrCtrl+N'),
        item('project.open', 'Open Project…', 'CmdOrCtrl+O'),
        { type: 'separator' },
        item('media.importFiles', 'Import Media…', 'CmdOrCtrl+I'),
        item('media.importFolder', 'Import Folder…', 'Shift+CmdOrCtrl+I'),
        item('media.importReference', 'Import Reference…', 'Alt+CmdOrCtrl+I'),
        { type: 'separator' },
        item('file.export', 'Export…', 'CmdOrCtrl+E'),
        item('file.clearExportCache', 'Clear Export Cache'),
        { type: 'separator' },
        item('project.saveAs', 'Save Project As…', 'Shift+CmdOrCtrl+S'),
        item('project.close', 'Close Project', 'Shift+CmdOrCtrl+W'),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        item('edit.undo', 'Undo', 'CmdOrCtrl+Z'),
        item('edit.redo', 'Redo', 'Shift+CmdOrCtrl+Z'),
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        ...(app.isPackaged
          ? []
          : [
              { role: 'reload' as const },
              { role: 'toggleDevTools' as const },
              { type: 'separator' as const },
            ]),
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

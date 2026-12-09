/** User-facing actions shared by buttons and the native menu. */
import type { MenuAction } from '../../../shared/ipc';
import { call, getState } from './store';

function isEditableElement(element: Element | null): boolean {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    return !element.readOnly && !element.disabled;
  }
  return element instanceof HTMLElement && element.isContentEditable;
}

export async function newProject(): Promise<void> {
  await call('project:create', {});
}

export async function openProject(): Promise<void> {
  await call('project:open', {});
}

export async function saveProjectAs(): Promise<void> {
  if (getState().project !== null) {
    await call('project:saveAs', {});
  }
}

export async function closeProject(): Promise<void> {
  await call('project:close', {});
}

/** ⌘Z: undo typing when a text field is focused, otherwise undo the last project edit. */
export async function undo(): Promise<void> {
  if (isEditableElement(document.activeElement)) {
    await call('app:nativeEdit', { action: 'undo' });
    return;
  }
  if (getState().project?.history.canUndo === true) {
    await call('edit:undo', {});
  }
}

export async function redo(): Promise<void> {
  if (isEditableElement(document.activeElement)) {
    await call('app:nativeEdit', { action: 'redo' });
    return;
  }
  if (getState().project?.history.canRedo === true) {
    await call('edit:redo', {});
  }
}

export async function renameProject(name: string): Promise<void> {
  await call('edit:apply', { command: { type: 'project.rename', name } });
}

export function runMenuAction(action: MenuAction): Promise<void> {
  switch (action) {
    case 'project.new':
      return newProject();
    case 'project.open':
      return openProject();
    case 'project.saveAs':
      return saveProjectAs();
    case 'project.close':
      return closeProject();
    case 'edit.undo':
      return undo();
    case 'edit.redo':
      return redo();
  }
}

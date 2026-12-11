/** User-facing actions shared by buttons and the native menu. */
import type { UserEditCommand } from '../../../shared/commands/edit-command';
import type { MenuAction } from '../../../shared/ipc';
import type { MediaRole } from '../../../shared/model/media';
import { call, getState, inform, setLibrary, setExportOpen, setSettingsOpen } from './store';

/** Inputs you type into (⌘Z belongs to their text); checkboxes, sliders etc. aren't. */
const TYPED_INPUTS = new Set(['text', 'search', 'number', 'email', 'url', 'tel', 'password']);

function isEditableElement(element: Element | null): boolean {
  if (element instanceof HTMLInputElement) {
    return TYPED_INPUTS.has(element.type) && !element.readOnly && !element.disabled;
  }
  if (element instanceof HTMLTextAreaElement) {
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

export async function applyEdit(command: UserEditCommand): Promise<boolean> {
  const result = await call('edit:apply', { command });
  return result.ok;
}

export async function renameProject(name: string): Promise<void> {
  await applyEdit({ type: 'project.rename', name });
}

export async function importMedia(
  mode: 'files' | 'folder',
  role: MediaRole = 'footage',
): Promise<void> {
  if (getState().project !== null) {
    await call('media:import', { mode, role });
  }
}

export async function removeMedia(mediaIds: readonly string[]): Promise<void> {
  if (mediaIds.length > 0) {
    await call('media:remove', { mediaIds });
  }
}

export async function relinkMedia(mediaId: string): Promise<void> {
  const result = await call('media:relink', { mediaId });
  if (result.ok && result.value.relinked > 0) {
    inform(
      result.value.relinked === 1
        ? 'Relinked 1 item.'
        : `Relinked ${String(result.value.relinked)} items (others were found in the same folder).`,
    );
  }
}

export async function checkMissingMedia(): Promise<void> {
  const result = await call('media:checkMissing', {});
  if (result.ok) {
    setLibrary(result.value);
    const missing = result.value.media.filter((item) => item.status === 'missing').length;
    inform(
      missing === 0 ? 'All media files are online.' : `${String(missing)} item(s) are missing.`,
    );
  }
}

/** Frees the open project's export caches (only the next export takes longer). */
async function clearExportCache(): Promise<void> {
  if (getState().project === null) {
    return;
  }
  const result = await call('project:clearExportCache', {});
  if (!result.ok) {
    return;
  }
  const megabytes = result.value.freedBytes / 1_000_000;
  inform(
    `Cleared the export cache (${megabytes < 1 ? 'under 1' : String(Math.round(megabytes))} MB). The next export rebuilds what it needs.`,
  );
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
    case 'media.importFiles':
      return importMedia('files');
    case 'media.importFolder':
      return importMedia('folder');
    case 'media.importReference':
      return importMedia('files', 'reference');
    case 'app.settings':
      setSettingsOpen(true);
      return Promise.resolve();
    case 'file.clearExportCache':
      return clearExportCache();
    case 'file.export':
      if (getState().project !== null) {
        setExportOpen(true);
      }
      return Promise.resolve();
  }
}

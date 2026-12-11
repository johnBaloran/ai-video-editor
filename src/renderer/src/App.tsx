import { startMaskService } from './features/masks/mask-service';
import { useEffect } from 'react';
import type { ReactElement } from 'react';

import { Notices } from './components/Notices';
import { EditorShell } from './features/editor/EditorShell';
import { SettingsDialog } from './features/settings/SettingsDialog';
import { ProjectPicker } from './features/project-picker/ProjectPicker';
import { runMenuAction } from './state/actions';
import { connectMirror, useAppState } from './state/store';

export function App(): ReactElement {
  const ready = useAppState((state) => state.ready);
  const project = useAppState((state) => state.project);

  useEffect(() => connectMirror(), []);
  // Person masks are made by a worker in this window when main asks for them.
  useEffect(() => startMaskService(), []);

  useEffect(
    () =>
      window.api.on('menu:action', (action) => {
        void runMenuAction(action);
      }),
    [],
  );

  return (
    <div className="flex h-screen flex-col bg-neutral-950 text-neutral-200 select-none">
      {!ready ? null : project === null ? <ProjectPicker /> : <EditorShell project={project} />}
      <SettingsDialog />
      <Notices />
    </div>
  );
}

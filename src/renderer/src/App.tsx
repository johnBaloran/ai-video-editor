import { useEffect } from 'react';
import type { ReactElement } from 'react';

import { Notices } from './components/Notices';
import { EditorShell } from './features/editor/EditorShell';
import { ProjectPicker } from './features/project-picker/ProjectPicker';
import { runMenuAction } from './state/actions';
import { connectProjectMirror, useAppState } from './state/store';

export function App(): ReactElement {
  const ready = useAppState((state) => state.ready);
  const project = useAppState((state) => state.project);

  useEffect(() => connectProjectMirror(), []);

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
      <Notices />
    </div>
  );
}

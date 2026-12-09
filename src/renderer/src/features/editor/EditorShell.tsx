import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';

import { toFrames } from '../../../../shared/brand';
import type { ProjectSnapshot } from '../../../../shared/model/project';
import { formatTimecode } from '../../../../shared/time';
import { EmptyState, Panel } from '../../components/Panel';
import { Splitter } from '../../components/Splitter';
import { StatusBar } from './StatusBar';
import { ProjectTitle } from './ProjectTitle';
import { clampSize, loadPanelSizes, savePanelSizes } from './layout';
import type { PanelSizes } from './layout';

function formatRate(project: ProjectSnapshot): string {
  const { num, den } = project.settings.frameRate;
  const fps = num / den;
  return Number.isInteger(fps) ? String(fps) : fps.toFixed(3).replace(/0+$/, '');
}

export function EditorShell({ project }: { readonly project: ProjectSnapshot }): ReactElement {
  const [sizes, setSizes] = useState<PanelSizes>(loadPanelSizes);

  const resize =
    (key: keyof PanelSizes, direction: 1 | -1) =>
    (delta: number): void => {
      setSizes((previous) => ({
        ...previous,
        [key]: clampSize(key, previous[key] + delta * direction),
      }));
    };

  useEffect(() => {
    savePanelSizes(sizes);
  }, [sizes]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-10 shrink-0 items-center gap-3 border-b border-neutral-800 px-3">
        <ProjectTitle name={project.name} />
        <span className="text-xs text-neutral-500">
          {project.settings.width}×{project.settings.height} · {formatRate(project)} fps
        </span>
      </header>

      <div className="flex min-h-0 flex-1">
        <Panel title="Media" className="shrink-0" style={{ width: sizes.mediaWidth }}>
          <EmptyState title="No media imported yet" detail="Media import arrives in Phase 2." />
        </Panel>
        <Splitter
          orientation="vertical"
          label="Resize media panel"
          onResize={resize('mediaWidth', 1)}
        />

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1">
            <Panel title="Viewer" className="flex-1">
              <div className="flex h-full flex-col">
                <div className="m-3 flex flex-1 items-center justify-center rounded bg-black text-xs text-neutral-600">
                  Nothing to play
                </div>
                <p className="pb-2 text-center font-mono text-xs text-neutral-500 tabular-nums">
                  {formatTimecode(toFrames(0), project.settings.frameRate)}
                </p>
              </div>
            </Panel>
            <Splitter
              orientation="vertical"
              label="Resize inspector and assistant"
              onResize={resize('rightWidth', -1)}
            />
            <div className="flex shrink-0 flex-col" style={{ width: sizes.rightWidth }}>
              <Panel title="Inspector" className="flex-1">
                <EmptyState
                  title="Nothing selected"
                  detail="Select a clip to edit its properties."
                />
              </Panel>
              <Splitter
                orientation="horizontal"
                label="Resize assistant panel"
                onResize={resize('assistantHeight', -1)}
              />
              <Panel
                title="Assistant"
                className="shrink-0"
                style={{ height: sizes.assistantHeight }}
              >
                <EmptyState
                  title="AI assistant is off"
                  detail="Optional. Arrives in Phase 6 and needs your own Claude API key."
                />
              </Panel>
            </div>
          </div>

          <Splitter
            orientation="horizontal"
            label="Resize timeline"
            onResize={resize('timelineHeight', -1)}
          />
          <Panel title="Timeline" className="shrink-0" style={{ height: sizes.timelineHeight }}>
            <EmptyState title="Timeline is empty" detail="Multitrack editing arrives in Phase 3." />
          </Panel>
        </div>
      </div>

      <StatusBar />
    </div>
  );
}

import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';

import type { ProjectSnapshot } from '../../../../shared/model/project';
import { EmptyState, Panel } from '../../components/Panel';
import { activeSequence, useAppState } from '../../state/store';
import type { Rational } from '../../../../shared/time';
import { ClipInspector } from '../inspector/ClipInspector';
import { ExportDialog } from '../export/ExportDialog';
import { ExportWatcher } from '../export/ExportWatcher';
import { RecipeDialogs } from '../recipes/RecipeDialogs';
import { MarkerInspector } from '../inspector/MarkerInspector';
import { MediaInspector } from '../inspector/MediaInspector';
import { MediaBrowser } from '../media-browser/MediaBrowser';
import { Timeline } from '../timeline/Timeline';
import { Viewer } from '../viewer/Viewer';
import { Splitter } from '../../components/Splitter';
import { StatusBar } from './StatusBar';
import { ProjectTitle } from './ProjectTitle';
import { clampSize, loadPanelSizes, savePanelSizes } from './layout';
import type { PanelSizes } from './layout';

function formatRate(rate: Rational): string {
  const { num, den } = rate;
  const fps = num / den;
  return Number.isInteger(fps) ? String(fps) : fps.toFixed(3).replace(/0+$/, '');
}

function InspectorContent(): ReactElement {
  const target = useAppState((state) => state.inspectorTarget);
  const hasMedia = useAppState((state) => state.selection.length > 0);
  const hasClips = useAppState((state) => state.timelineView.selection.length > 0);
  const hasMarker = useAppState((state) => state.timelineView.selectedMarkerId !== null);
  if (target === 'clips' && hasClips) {
    return <ClipInspector />;
  }
  if (target === 'marker' && hasMarker) {
    return <MarkerInspector />;
  }
  return hasMedia ? (
    <MediaInspector />
  ) : (
    <EmptyState title="Nothing selected" detail="Select media or a clip to see its details." />
  );
}

/** The active sequence's name, size and rate (what the timeline and viewer are working in). */
function SequenceSummary(): ReactElement | null {
  const sequence = useAppState(activeSequence)?.sequence;
  if (sequence === undefined) {
    return null;
  }
  return (
    <span className="text-xs text-neutral-500" data-testid="sequence-summary">
      {sequence.name} · {sequence.width}×{sequence.height} · {formatRate(sequence.frameRate)} fps
    </span>
  );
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
        <SequenceSummary />
      </header>

      <div className="flex min-h-0 flex-1">
        <Panel title="Media" className="shrink-0" style={{ width: sizes.mediaWidth }}>
          <MediaBrowser />
        </Panel>
        <Splitter
          orientation="vertical"
          label="Resize media panel"
          onResize={resize('mediaWidth', 1)}
        />

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1">
            <Panel title="Viewer" className="flex-1">
              <Viewer />
            </Panel>
            <Splitter
              orientation="vertical"
              label="Resize inspector and assistant"
              onResize={resize('rightWidth', -1)}
            />
            <div className="flex shrink-0 flex-col" style={{ width: sizes.rightWidth }}>
              <Panel title="Inspector" className="flex-1">
                <InspectorContent />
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
                  detail="Coming later — optional, with your own Claude API key."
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
            <Timeline />
          </Panel>
        </div>
      </div>

      <StatusBar />
      <RecipeDialogs />
      <ExportDialog />
      <ExportWatcher />
    </div>
  );
}

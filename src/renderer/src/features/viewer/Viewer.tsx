import type { ReactElement } from 'react';

import { setViewerMode, useAppState } from '../../state/store';
import type { ViewerMode } from '../../state/store';
import { ReferencePane } from '../compare/ReferencePane';
import { ProgramViewer } from '../program/ProgramViewer';
import { SourceViewer } from './SourceViewer';

const TABS: readonly { readonly mode: ViewerMode; readonly label: string }[] = [
  { mode: 'source', label: 'Source' },
  { mode: 'timeline', label: 'Timeline' },
  { mode: 'compare', label: 'Compare' },
];

/** The viewer shows either a media item (Source) or the sequence (Timeline). */
export function Viewer(): ReactElement {
  const mode = useAppState((state) => state.viewerMode);
  return (
    <div className="flex h-full flex-col">
      <div
        role="tablist"
        aria-label="Viewer"
        className="flex h-7 shrink-0 gap-1 border-b border-neutral-800 px-2"
      >
        {TABS.map((tab) => (
          <button
            key={tab.mode}
            type="button"
            role="tab"
            aria-selected={mode === tab.mode}
            className={`px-2 text-xs ${mode === tab.mode ? 'border-b-2 border-sky-500 text-neutral-100' : 'text-neutral-500 hover:text-neutral-300'}`}
            onClick={() => {
              setViewerMode(tab.mode);
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1">
        {mode === 'source' ? (
          <SourceViewer />
        ) : mode === 'timeline' ? (
          <ProgramViewer />
        ) : (
          // Side by side: the reference follows the playhead slot by slot; play from either.
          <div className="grid h-full grid-cols-2 gap-px bg-neutral-800">
            <div className="min-w-0 bg-neutral-900">
              <ReferencePane />
            </div>
            <div className="min-w-0 bg-neutral-900">
              <ProgramViewer />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

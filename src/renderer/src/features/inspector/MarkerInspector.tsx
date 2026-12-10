import { useState } from 'react';
import type { ReactElement } from 'react';

import { toFrames } from '../../../../shared/brand';
import { MARKER_COLOURS } from '../../../../shared/model/timeline';
import type { Marker, SequenceTimeline } from '../../../../shared/model/timeline';
import { formatTimecode } from '../../../../shared/time';
import { EmptyState } from '../../components/Panel';
import {
  activeSequence,
  showSequenceInViewer,
  updateTimelineView,
  useAppState,
} from '../../state/store';
import { MARKER_CLASSES } from '../timeline/marker-colours';
import { sendTimelineCommand } from '../timeline/run-action';

/** The marker selected on the timeline ruler: its note, colour and position. */
export function MarkerInspector(): ReactElement {
  const sequence = useAppState(activeSequence);
  const markerId = useAppState((state) => state.timelineView.selectedMarkerId);
  const marker = sequence?.markers.find((candidate) => candidate.id === markerId);
  if (sequence === undefined || marker === undefined) {
    return <EmptyState title="Nothing selected" detail="Select a marker to edit its note." />;
  }
  // Keyed so the note field resets when another marker is selected.
  return <MarkerDetails key={marker.id} sequence={sequence} marker={marker} />;
}

function MarkerDetails({
  sequence,
  marker,
}: {
  readonly sequence: SequenceTimeline;
  readonly marker: Marker;
}): ReactElement {
  const [note, setNote] = useState(marker.note);
  const rate = sequence.sequence.frameRate;
  const update = (changes: { note?: string; colour?: Marker['colour'] }): void => {
    sendTimelineCommand({
      type: 'marker.update',
      sequenceId: sequence.sequence.id,
      markerId: marker.id,
      ...changes,
    });
  };

  return (
    <div className="p-3" data-testid="marker-inspector">
      <p className="mb-2 text-sm text-neutral-100">
        {marker.duration === 0 ? 'Marker' : 'Range marker'}
      </p>
      <div className="flex justify-between py-0.5 text-xs">
        <span className="text-neutral-500">Start</span>
        <span className="font-mono text-neutral-200">{formatTimecode(marker.start, rate)}</span>
      </div>
      {marker.duration > 0 ? (
        <div className="flex justify-between py-0.5 text-xs">
          <span className="text-neutral-500">Duration</span>
          <span className="font-mono text-neutral-200">
            {formatTimecode(marker.duration, rate)}
          </span>
        </div>
      ) : null}
      <label className="mt-3 block text-xs text-neutral-500">
        Note
        <textarea
          aria-label="Marker note"
          rows={4}
          maxLength={2000}
          className="mt-1 w-full resize-y rounded border border-neutral-700 bg-neutral-950 p-2 text-sm text-neutral-100"
          value={note}
          placeholder="What goes here? (e.g. wide shot, on the beat)"
          onChange={(event) => {
            setNote(event.target.value);
          }}
          onBlur={() => {
            // One undo step per edit of the note, not per keystroke.
            if (note !== marker.note) {
              update({ note });
            }
          }}
        />
      </label>
      <div className="mt-2 flex gap-1.5" role="radiogroup" aria-label="Marker colour">
        {MARKER_COLOURS.map((colour) => (
          <button
            key={colour}
            type="button"
            role="radio"
            aria-checked={marker.colour === colour}
            aria-label={`Colour ${colour}`}
            className={`h-5 w-5 rounded-full ${MARKER_CLASSES[colour].fill} ${marker.colour === colour ? 'ring-2 ring-white' : 'opacity-70 hover:opacity-100'}`}
            onClick={() => {
              update({ colour });
            }}
          />
        ))}
      </div>
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          className="rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-800"
          onClick={() => {
            showSequenceInViewer();
            updateTimelineView({ playing: false, playhead: marker.start });
          }}
        >
          Go to marker
        </button>
        <button
          type="button"
          className="rounded border border-neutral-700 px-2 py-1 text-xs text-red-300 hover:bg-red-950"
          onClick={() => {
            sendTimelineCommand({
              type: 'marker.remove',
              sequenceId: sequence.sequence.id,
              markerIds: [marker.id],
            });
            updateTimelineView({ selectedMarkerId: null });
          }}
        >
          Delete marker
        </button>
      </div>
      <p className="mt-3 text-[11px] text-neutral-600">
        {formatTimecode(toFrames(marker.start + marker.duration), rate)} end · drag on the ruler to
        move
      </p>
    </div>
  );
}

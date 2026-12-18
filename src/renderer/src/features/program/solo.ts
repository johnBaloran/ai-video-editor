import type { SequenceTimeline } from '../../../../shared/model/timeline';

/** What plays while a track is soloed: every other audio track muted (preview only, not saved). */
export function soloed(sequence: SequenceTimeline, trackId: string | null): SequenceTimeline {
  return trackId === null || !sequence.tracks.some((track) => track.id === trackId)
    ? sequence
    : {
        ...sequence,
        tracks: sequence.tracks.map((track) =>
          track.kind === 'audio' && track.id !== trackId ? { ...track, muted: true } : track,
        ),
      };
}

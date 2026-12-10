/** Adding text and captions to the open sequence (one undoable edit each). */
import { toFrames } from '../../../../shared/brand';
import type { SequenceTimeline, TextItem } from '../../../../shared/model/timeline';
import { DEFAULT_TEXT_STYLE, TEXT_STYLES } from '../../../../shared/text/styles';
import { call, inform, updateTimelineView } from '../../state/store';
import { sendTimelineCommand } from './run-action';

/** The top video track with no text in [from, to), or undefined. */
function freeTrack(sequence: SequenceTimeline, from: number, to: number): string | undefined {
  return sequence.tracks
    .filter((track) => track.kind === 'video' && !track.locked)
    .sort((a, b) => b.index - a.index)
    .find(
      (track) =>
        !sequence.texts.some(
          (text) =>
            text.trackId === track.id && text.start < to && from < text.start + text.duration,
        ),
    )?.id;
}

function newText(
  sequence: SequenceTimeline,
  trackId: string,
  start: number,
  duration: number,
): TextItem {
  return {
    id: crypto.randomUUID(),
    sequenceId: sequence.sequence.id,
    trackId,
    start: toFrames(start),
    duration: toFrames(Math.max(1, duration)),
    content: 'Your text',
    style: DEFAULT_TEXT_STYLE,
    animation: { in: 'fade', out: 'fade', frames: toFrames(8) },
    corners: null,
  };
}

/** A three-second title at the playhead, on the top video track with room. */
export function addTextAtPlayhead(sequence: SequenceTimeline, playhead: number): void {
  const rate = sequence.sequence.frameRate;
  const duration = Math.round((3 * rate.num) / rate.den);
  const trackId = freeTrack(sequence, playhead, playhead + duration);
  if (trackId === undefined) {
    inform('Every video track already has text here — add a video track first.');
    return;
  }
  const item = newText(sequence, trackId, playhead, duration);
  sendTimelineCommand({ type: 'text.add', sequenceId: sequence.sequence.id, items: [item] });
  updateTimelineView({ selection: [item.id] });
}

/** Captions from an .srt, as caption-style text on the top video track that has room. */
export async function importCaptions(sequence: SequenceTimeline): Promise<void> {
  const read = await call('captions:read', {});
  if (!read.ok || read.value === null) {
    return;
  }
  const rate = sequence.sequence.frameRate;
  const frame = (ms: number): number => Math.round((ms / 1000) * (rate.num / rate.den));
  const cues = read.value;
  const first = frame(cues[0]?.start ?? 0);
  const last = frame(cues[cues.length - 1]?.end ?? 0);
  const trackId = freeTrack(sequence, first, last);
  if (trackId === undefined) {
    inform('No video track is free for the captions — add a video track first.');
    return;
  }
  const caption =
    TEXT_STYLES.find((preset) => preset.id === 'caption')?.style ?? DEFAULT_TEXT_STYLE;
  const items: TextItem[] = [];
  cues.forEach((cue, index) => {
    const start = frame(cue.start);
    // Rounded to frames, a cue ends where the next begins at the latest (never overlapping).
    const next = cues[index + 1];
    const end = Math.min(frame(cue.end), next === undefined ? Infinity : frame(next.start));
    if (end > start) {
      items.push({
        ...newText(sequence, trackId, start, end - start),
        content: cue.text,
        style: caption,
        animation: { in: 'none', out: 'none', frames: toFrames(4) },
      });
    }
  });
  if (items.length > 0) {
    sendTimelineCommand({ type: 'text.add', sequenceId: sequence.sequence.id, items });
    inform(`Added ${String(items.length)} captions.`);
  }
}

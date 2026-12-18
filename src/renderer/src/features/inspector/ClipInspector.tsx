import type { ReactElement, ReactNode } from 'react';

import { toFrames } from '../../../../shared/brand';
import type { Clip, SequenceTimeline } from '../../../../shared/model/timeline';
import { mediaFacts } from '../../../../shared/timeline/media-facts';
import { convertFrames, formatTimecode } from '../../../../shared/time';
import { EmptyState } from '../../components/Panel';
import { activeSequence, setViewerMedia, useAppState } from '../../state/store';
import { withLinked } from '../timeline/edits';
import { ColourControls } from './ColourControls';
import { AudioControls } from './AudioControls';
import { PersonControls } from './PersonControls';
import { CutFlow } from './CutFlow';
import { TightenSpeech } from './TightenSpeech';
import { EffectsControls } from './EffectsControls';
import { LookMatch } from './LookMatch';
import { SpeedControls } from './SpeedControls';
import { TextInspector } from './TextInspector';
import { TransitionControls } from './TransitionControls';
import { sourceUnits } from '../../../../shared/timeline/speed';
import { libraryLookup } from '../timeline/edits';
import { TransformControls } from './TransformControls';
import { sendTimelineCommand } from '../timeline/run-action';
import { mediaName } from '../../../../shared/model/media';

function Row({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div className="flex justify-between gap-3 py-0.5 text-xs">
      <span className="text-neutral-500">{label}</span>
      <span className="truncate text-right font-mono text-neutral-200">{children}</span>
    </div>
  );
}

function Action({
  label,
  onClick,
}: {
  readonly label: string;
  readonly onClick: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      className="rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-800"
      onClick={onClick}
    >
      {label}
    </button>
  );
}

/** Details of the clips selected in the timeline. */
export function ClipInspector(): ReactElement {
  const sequence = useAppState(activeSequence);
  const selection = useAppState((state) => state.timelineView.selection);
  if (sequence === undefined) {
    return <EmptyState title="Nothing selected" detail="Select a clip to see its details." />;
  }
  const text = sequence.texts.find((candidate) => selection.includes(candidate.id));
  if (text !== undefined) {
    return <TextInspector item={text} />;
  }
  const selected = sequence.clips.filter((clip) => selection.includes(clip.id));
  if (selected.length === 0) {
    return <EmptyState title="Nothing selected" detail="Select a clip to see its details." />;
  }
  return <ClipDetails sequence={sequence} clips={selected} />;
}

function ClipDetails({
  sequence,
  clips,
}: {
  readonly sequence: SequenceTimeline;
  readonly clips: readonly Clip[];
}): ReactElement {
  const media = useAppState((state) => state.library.media);
  const rate = sequence.sequence.frameRate;
  const group = withLinked(
    sequence.clips,
    clips.map((clip) => clip.id),
  );
  const linked = clips.some((clip) => clip.linkId !== null);
  const remove = (ripple: boolean): void => {
    sendTimelineCommand({
      type: 'timeline.delete',
      sequenceId: sequence.sequence.id,
      clipIds: clips.map((clip) => clip.id),
      ripple,
    });
  };
  const setLink = (linkId: string | null): void => {
    sendTimelineCommand({
      type: 'timeline.setLink',
      sequenceId: sequence.sequence.id,
      clipIds: linkId === null ? [...group] : clips.map((clip) => clip.id),
      linkId,
    });
  };
  const actions = (
    <div className="mt-3 flex flex-wrap gap-2">
      {linked ? (
        <Action
          label="Unlink"
          onClick={() => {
            setLink(null);
          }}
        />
      ) : clips.length > 1 ? (
        <Action
          label="Link"
          onClick={() => {
            setLink(crypto.randomUUID());
          }}
        />
      ) : null}
      <Action
        label="Delete"
        onClick={() => {
          remove(false);
        }}
      />
      <Action
        label="Ripple delete"
        onClick={() => {
          remove(true);
        }}
      />
    </div>
  );
  // Picture placement for the selected clips on video tracks.
  const videoTrackIds = new Set(
    sequence.tracks.filter((track) => track.kind === 'video').map((track) => track.id),
  );
  const videoClips = clips.filter((candidate) => videoTrackIds.has(candidate.trackId));
  const transform =
    videoClips.length === 0 ? null : (
      <TransformControls
        sequence={sequence}
        clips={videoClips}
        media={new Map(media.map((item) => [item.id, item]))}
      />
    );
  const colour =
    videoClips.length === 0 ? null : (
      <ColourControls sequenceId={sequence.sequence.id} clips={videoClips} />
    );

  const [clip] = clips;
  if (clips.length > 1 || clip === undefined) {
    const start = Math.min(...clips.map((c) => c.start));
    const end = Math.max(...clips.map((c) => c.start + c.duration));
    return (
      <div className="p-3" data-testid="clip-inspector">
        <p className="mb-2 text-sm text-neutral-200">{clips.length} clips selected</p>
        <Row label="Span">{formatTimecode(toFrames(end - start), rate)}</Row>
        {actions}
        {transform}
        {colour}
      </div>
    );
  }

  const item = media.find((candidate) => candidate.id === clip.mediaId);
  const mediaById = new Map(media.map((candidate) => [candidate.id, candidate]));
  const track = sequence.tracks.find((candidate) => candidate.id === clip.trackId);
  const facts = item === undefined ? undefined : mediaFacts(item.id, item.info, item.role);
  // Source points shown at the media's own frame rate (or the sequence rate for sound-only media).
  const sourceRate = item?.info.video?.frameRate ?? rate;
  const sourceTimecode = (units: number): string =>
    facts === undefined
      ? '—'
      : formatTimecode(convertFrames(toFrames(units), facts.rate, sourceRate, 'floor'), sourceRate);
  const sourceLength =
    facts === undefined ? 0 : sourceUnits(clip, clip.duration, rate, facts.rate, 'ceil');
  const partners = sequence.clips.filter(
    (other) => other.id !== clip.id && clip.linkId !== null && other.linkId === clip.linkId,
  );

  return (
    <div className="p-3" data-testid="clip-inspector">
      <p className="mb-2 truncate text-sm text-neutral-100" title={item?.path}>
        {item === undefined ? 'Missing media' : mediaName(item)}
      </p>
      <Row label="Track">{track?.name ?? '—'}</Row>
      <Row label="Start">{formatTimecode(clip.start, rate)}</Row>
      <Row label="End">{formatTimecode(toFrames(clip.start + clip.duration), rate)}</Row>
      <Row label="Duration">{formatTimecode(clip.duration, rate)}</Row>
      <Row label="Source in">{sourceTimecode(clip.sourceIn)}</Row>
      <Row label="Source out">{sourceTimecode(clip.sourceIn + sourceLength)}</Row>
      <Row label="Linked with">
        {partners.length === 0
          ? 'nothing'
          : partners
              .map((partner) => sequence.tracks.find((t) => t.id === partner.trackId)?.name ?? '?')
              .join(', ')}
      </Row>
      {actions}
      {transform}
      {colour}
      {track?.kind === 'video' ? <LookMatch sequence={sequence} clip={clip} media={media} /> : null}
      <TransitionControls sequence={sequence} clip={clip} lookup={libraryLookup(media)} />
      <SpeedControls sequence={sequence} clip={clip} />
      {track?.kind === 'video' ? (
        <>
          <EffectsControls sequence={sequence} clip={clip} />
          <PersonControls sequence={sequence} clip={clip} item={item} />
          <CutFlow sequence={sequence} clip={clip} items={mediaById} />
          <TightenSpeech sequence={sequence} clip={clip} item={item} />
        </>
      ) : (
        <AudioControls sequence={sequence} clip={clip} item={item} />
      )}
      {item !== undefined ? (
        <button
          type="button"
          className="mt-2 text-xs text-sky-400 hover:underline"
          onClick={() => {
            setViewerMedia(item.id);
          }}
        >
          Open media in Source viewer
        </button>
      ) : null}
    </div>
  );
}

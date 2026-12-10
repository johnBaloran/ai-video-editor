import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';

import { NEUTRAL_COLOUR } from '../../../../shared/colour/grade';
import { averageLook, matchLook } from '../../../../shared/colour/look-match';
import type { LookStats } from '../../../../shared/colour/look-match';
import type { MediaItem } from '../../../../shared/model/media';
import type { StyleProfile } from '../../../../shared/model/style-profile';
import type { Clip, SequenceTimeline } from '../../../../shared/model/timeline';
import { mediaFacts } from '../../../../shared/timeline/media-facts';
import { playedFrames } from '../../../../shared/timeline/speed';
import { framesToSeconds } from '../../../../shared/time';
import { call, inform } from '../../state/store';
import { sendTimelineCommand } from '../timeline/run-action';

const field =
  'w-full rounded border border-neutral-700 bg-neutral-950 px-1.5 py-1 text-xs text-neutral-200';

/** A starting grade that brings this clip's colour to a reference reel's (or one of its shots). */
export function LookMatch({
  sequence,
  clip,
  media,
}: {
  readonly sequence: SequenceTimeline;
  readonly clip: Clip;
  readonly media: readonly MediaItem[];
}): ReactElement | null {
  const references = media.filter(
    (item) => item.role === 'reference' && item.derived.analysis?.status === 'ready',
  );
  const [profiles, setProfiles] = useState<ReadonlyMap<string, StyleProfile>>(new Map());
  const [busy, setBusy] = useState(false);
  const ids = references.map((item) => item.id).join(',');
  useEffect(() => {
    const wanted = ids === '' ? [] : ids.split(',');
    void Promise.all(
      wanted.map(async (mediaId) => {
        const result = await call('media:styleProfile', { mediaId });
        return result.ok && result.value !== null ? ([mediaId, result.value] as const) : null;
      }),
    ).then((loaded) => {
      setProfiles(new Map(loaded.filter((entry) => entry !== null)));
    });
  }, [ids]);
  if (references.length === 0) {
    return null;
  }
  const item = media.find((candidate) => candidate.id === clip.mediaId);
  const facts = item === undefined ? undefined : mediaFacts(item.id, item.info, item.role);

  const match = async (value: string): Promise<void> => {
    const [referenceId = '', which = 'all'] = value.split(':');
    const profile = profiles.get(referenceId);
    if (profile === undefined || facts === undefined) {
      return;
    }
    const shot = which === 'all' ? undefined : profile.shots[Number(which)];
    const target: LookStats = shot ?? averageLook(profile.shots);
    const rate = sequence.sequence.frameRate;
    const fromSeconds = framesToSeconds(clip.sourceIn, facts.rate);
    const durationSeconds = Math.min(
      600,
      Math.max(0.1, (playedFrames(clip.speed, clip.duration) * rate.den) / rate.num),
    );
    setBusy(true);
    const measured = await call('colour:measure', {
      mediaId: clip.mediaId,
      fromSeconds,
      durationSeconds,
    });
    setBusy(false);
    if (!measured.ok) {
      return;
    }
    const fitted = matchLook(measured.value, target);
    const current = clip.colour ?? NEUTRAL_COLOUR;
    sendTimelineCommand({
      type: 'clip.colour',
      sequenceId: sequence.sequence.id,
      clipIds: [clip.id],
      // The match sets exposure, balance and saturation; curves, HSL, wheels and a LUT stay.
      colour: {
        ...current,
        exposure: fitted.exposure,
        temperature: fitted.temperature,
        tint: fitted.tint,
        saturation: fitted.saturation,
      },
    });
    const name =
      references.find((reference) => reference.id === referenceId)?.fileName ?? 'the reference';
    inform(
      `Matched the look of ${name}${shot === undefined ? '' : `, shot ${String(Number(which) + 1)}`} — fine-tune it to taste.`,
    );
  };

  return (
    <div className="mb-1.5">
      <select
        aria-label="Match a reference"
        className={field}
        value=""
        disabled={busy}
        title="A starting grade from a reference reel's measured colour (no AI)"
        onChange={(event) => {
          void match(event.target.value);
        }}
      >
        <option value="">{busy ? 'Measuring…' : 'Match a reference…'}</option>
        {references.map((reference) => {
          const profile = profiles.get(reference.id);
          return (
            <optgroup key={reference.id} label={reference.fileName}>
              <option value={`${reference.id}:all`} disabled={profile === undefined}>
                Whole reel
              </option>
              {(profile?.shots ?? []).map((_shot, index) => (
                <option key={index} value={`${reference.id}:${String(index)}`}>
                  Shot {index + 1}
                </option>
              ))}
            </optgroup>
          );
        })}
      </select>
    </div>
  );
}

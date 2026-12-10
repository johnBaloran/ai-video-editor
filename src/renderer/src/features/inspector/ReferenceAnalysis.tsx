import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';

import { mediaUrl } from '../../../../shared/media-urls';
import type { MediaItem } from '../../../../shared/model/media';
import { cutsOnBeat } from '../../../../shared/model/rhythm';
import type { Rhythm } from '../../../../shared/model/rhythm';
import type { StyleProfile } from '../../../../shared/model/style-profile';
import { call, setRecipeDialog } from '../../state/store';

function Stat({ label, value }: { readonly label: string; readonly value: string }): ReactElement {
  return (
    <div className="flex justify-between py-0.5">
      <span className="text-neutral-500">{label}</span>
      <span className="font-mono text-neutral-200">{value}</span>
    </div>
  );
}

const percent = (value: number): string => `${String(Math.round(value * 100))}%`;
const seconds = (value: number): string => `${value.toFixed(2)} s`;

/** The measured style of a reference reel: pacing, shot colours, sound and a contact sheet. */
export function ReferenceAnalysis({ item }: { readonly item: MediaItem }): ReactElement {
  const analysis = item.derived.analysis;
  const version = analysis?.status === 'ready' ? analysis.version : null;
  const [loaded, setLoaded] = useState<{ version: string; profile: StyleProfile | null } | null>(
    null,
  );
  const tempoVersion = item.tempo?.analysedAt ?? null;
  const [rhythm, setRhythm] = useState<{ version: string; value: Rhythm | null } | null>(null);

  useEffect(() => {
    if (tempoVersion === null) {
      return undefined;
    }
    let active = true;
    void call('media:rhythm', { mediaId: item.id }).then((result) => {
      if (active && result.ok) {
        setRhythm({ version: tempoVersion, value: result.value });
      }
    });
    return () => {
      active = false;
    };
  }, [item.id, tempoVersion]);

  useEffect(() => {
    if (version === null) {
      return undefined;
    }
    let active = true;
    void call('media:styleProfile', { mediaId: item.id }).then((result) => {
      if (active && result.ok) {
        setLoaded({ version, profile: result.value });
      }
    });
    return () => {
      active = false;
    };
  }, [item.id, version]);

  if (analysis === undefined || analysis.status === 'pending') {
    return (
      <p className="px-3 py-2 text-neutral-400" data-testid="reference-analysis">
        Measuring cuts, pacing, colour and sound…
      </p>
    );
  }
  if (analysis.status === 'failed') {
    return (
      <div className="px-3 py-2 text-red-300" data-testid="reference-analysis">
        <p>Analysis failed: {analysis.error ?? 'unknown error'}</p>
        <button
          type="button"
          className="mt-1 rounded border border-neutral-700 px-2 py-0.5 text-neutral-200 hover:bg-neutral-800"
          onClick={() => void call('media:regenerate', { mediaIds: [item.id] })}
        >
          Try again
        </button>
      </div>
    );
  }
  const profile = loaded?.version === version ? loaded.profile : null;
  if (profile === null) {
    return <p className="px-3 py-2 text-neutral-500">Loading analysis…</p>;
  }
  const fps = profile.frameRate.num / profile.frameRate.den;
  const beats = rhythm?.version === tempoVersion ? rhythm.value : null;
  const onBeat =
    beats?.bpm === null || beats === null
      ? null
      : cutsOnBeat(
          profile.shots.slice(1).map((shot) => shot.start / fps),
          beats.beatsUs,
          1 / fps,
        );
  return (
    <section className="px-3 py-2" data-testid="reference-analysis" aria-label="Reference analysis">
      <h3 className="mb-1 font-semibold tracking-wide text-neutral-400 uppercase">Style</h3>
      <Stat label="Shots" value={String(profile.pacing.shotCount)} />
      <Stat label="Average shot" value={seconds(profile.pacing.meanSeconds)} />
      <Stat label="Median shot" value={seconds(profile.pacing.medianSeconds)} />
      <Stat
        label="Shortest / longest"
        value={`${seconds(profile.pacing.minSeconds)} / ${seconds(profile.pacing.maxSeconds)}`}
      />
      <Stat label="Cuts per minute" value={profile.pacing.cutsPerMinute.toFixed(1)} />
      <Stat
        label="Tempo"
        value={
          item.tempo === null
            ? 'measuring…'
            : item.tempo.bpm === null
              ? 'no steady beat'
              : `${item.tempo.bpm.toFixed(1)} BPM`
        }
      />
      {onBeat === null ? null : <Stat label="Cuts on the beat" value={percent(onBeat)} />}
      {profile.audio === null ? (
        <Stat label="Sound" value="none" />
      ) : (
        <>
          <Stat
            label="Loudness"
            value={
              profile.audio.loudnessLufs === null
                ? '—'
                : `${profile.audio.loudnessLufs.toFixed(1)} LUFS`
            }
          />
          <Stat label="Sound vs silence" value={percent(profile.audio.audibleRatio)} />
        </>
      )}
      {/* One bar per shot: width = length, colour = the shot's average colour. */}
      <div
        className="mt-2 flex h-5 overflow-hidden rounded"
        role="img"
        aria-label={`Shot strip: ${String(profile.shots.length)} shots`}
        data-testid="shot-strip"
      >
        {profile.shots.map((shot) => (
          <div
            key={shot.start}
            className="h-full border-r border-neutral-950 last:border-r-0"
            title={`${seconds(shot.duration / fps)} · brightness ${percent(shot.brightness)}`}
            style={{
              flexGrow: shot.duration,
              backgroundColor: `rgb(${String(Math.round(shot.colour.r * 255))} ${String(Math.round(shot.colour.g * 255))} ${String(Math.round(shot.colour.b * 255))})`,
            }}
          />
        ))}
      </div>
      <img
        alt="Contact sheet: one frame from each shot"
        className="mt-2 w-full rounded"
        src={mediaUrl('analysis', item.id, analysis.version)}
      />
      <button
        type="button"
        className="mt-2 w-full rounded bg-sky-700 px-2 py-1 text-xs text-white hover:bg-sky-600"
        onClick={() => {
          const recipeId = crypto.randomUUID();
          void call('recipes:fromReference', { mediaId: item.id, recipeId }).then((result) => {
            if (result.ok) {
              setRecipeDialog({ kind: 'editor', recipeId: result.value.recipeId });
            }
          });
        }}
      >
        Make recipe
      </button>
      <p className="mt-1 text-[11px] text-neutral-600">
        Measured on this Mac — no AI, nothing uploaded.
      </p>
    </section>
  );
}

import { LanguagePicker } from './LanguagePicker';
import { MusicSections } from './MusicSections';
import { TranscriptSection } from './TranscriptSection';
import { ShotsSection } from './ShotsSection';
import { useEffect, useMemo, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';

import { CollectionNameSchema, mediaName, TagSchema } from '../../../../shared/model/media';
import type { Collection, MediaItem } from '../../../../shared/model/media';
import { PROXY_HEIGHTS } from '../../../../shared/settings';
import type { AppSettings } from '../../../../shared/settings';
import {
  formatBytes,
  formatCodec,
  formatDate,
  formatDuration,
  formatFrameRate,
  formatResolution,
} from '../../lib/format';
import { applyEdit, relinkMedia, removeMedia } from '../../state/actions';
import { call, notify, useAppState } from '../../state/store';
import { ReferenceAnalysis } from './ReferenceAnalysis';
import { usage } from '../media-browser/filter';
import { analysable, transcribable } from '../media-browser/media-menu';

function Row({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <>
      <dt className="text-neutral-500">{label}</dt>
      <dd className="min-w-0 truncate text-neutral-300 select-text">{children}</dd>
    </>
  );
}

function Section({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <section className="border-t border-neutral-800 px-3 py-2">
      <h3 className="mb-1.5 text-[10px] font-semibold tracking-wide text-neutral-500 uppercase">
        {title}
      </h3>
      {children}
    </section>
  );
}

function describeColour(parts: readonly (string | null)[]): string {
  const tagged = parts.filter((part) => part !== null);
  return tagged.length === 0 ? 'Not tagged' : tagged.join(' · ');
}

const buttonClass =
  'rounded border border-neutral-700 px-2 py-1 text-xs hover:bg-neutral-800 disabled:opacity-40';

export function MediaInspector(): ReactElement | null {
  const selection = useAppState((state) => state.selection);
  const library = useAppState((state) => state.library);
  const items = selection.flatMap((id) => library.media.filter((item) => item.id === id));

  if (items.length === 0) {
    return null;
  }
  const [first] = items;
  return items.length === 1 && first !== undefined ? (
    <SingleMedia item={first} collections={library.collections} />
  ) : (
    <MultipleMedia items={items} collections={library.collections} />
  );
}

function SingleMedia({
  item,
  collections,
}: {
  readonly item: MediaItem;
  readonly collections: readonly Collection[];
}): ReactElement {
  const { video, audio } = item.info;
  const sequences = useAppState((state) => state.timeline.sequences);
  const usedIn = useMemo(() => usage(sequences).get(item.id) ?? [], [sequences, item.id]);
  const proxy = item.derived.proxy;
  return (
    <div className="text-xs">
      <div className="flex items-start gap-2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <p className="font-medium break-all text-neutral-200">{mediaName(item)}</p>
          {item.displayName === null ? null : (
            <p className="break-all text-neutral-500" title="The file isn’t renamed">
              {item.fileName}
            </p>
          )}
        </div>
        <FavouriteButton items={[item]} />
      </div>
      {item.role === 'reference' ? (
        <p
          className="mx-3 mb-2 rounded border border-violet-900 bg-violet-950/60 p-2 text-violet-200"
          data-testid="reference-note"
        >
          Reference — read-only. View, analyse and compare it; it can't be placed on a timeline, so
          it never ends up in an export.
        </p>
      ) : null}
      {item.role === 'reference' ? <ReferenceAnalysis item={item} /> : null}
      {item.status === 'missing' ? (
        <div className="mx-3 mb-2 rounded border border-red-900 bg-red-950/60 p-2 text-red-200">
          <p>The original file can't be found at:</p>
          <p className="mt-0.5 break-all text-red-300 select-text">{item.path}</p>
          <button
            type="button"
            className={`${buttonClass} mt-2 border-red-800`}
            onClick={() => void relinkMedia(item.id)}
          >
            Relink…
          </button>
        </div>
      ) : null}

      <Section title="Details">
        <dl className="grid grid-cols-[6rem_1fr] gap-x-2 gap-y-0.5">
          <Row label="Duration">
            {item.kind === 'image'
              ? 'Still image — any length'
              : formatDuration(item.info.durationUs)}
          </Row>
          {video === null ? null : (
            <>
              <Row label="Resolution">
                {formatResolution(item)}
                {video.rotation === 0 ? '' : ` (rotated ${String(video.rotation)}°)`}
              </Row>
              <Row label="Frame rate">
                {formatFrameRate(video.frameRate)} fps{video.variableFrameRate ? ' (variable)' : ''}
              </Row>
              <Row label="Video">
                {formatCodec(item)}
                {video.profile === null ? '' : ` · ${video.profile}`}
              </Row>
              <Row label="Pixel format">{video.pixelFormat ?? '—'}</Row>
              <Row label="Colour">
                {describeColour([
                  video.colorPrimaries,
                  video.colorTransfer,
                  video.colorSpace,
                  video.colorRange,
                ])}
              </Row>
            </>
          )}
          <Row label="Audio">
            {audio === null
              ? 'None'
              : `${audio.codec.toUpperCase()} · ${String(audio.sampleRate / 1000)} kHz · ${audio.channelLayout ?? `${String(audio.channels)} ch`}`}
          </Row>
          {audio === null ? null : (
            <Row label="Tempo">
              {item.tempo === null ? (
                <button
                  type="button"
                  className="text-sky-400 hover:underline"
                  onClick={() => void call('media:detectBeats', { mediaIds: [item.id] })}
                >
                  Detect beats
                </button>
              ) : item.tempo.bpm === null ? (
                'No steady beat'
              ) : (
                `${item.tempo.bpm.toFixed(1)} BPM`
              )}
            </Row>
          )}
          {audio === null ? null : <MusicSections item={item} />}
          <Row label="Used in">{usedIn.length === 0 ? 'Not used yet' : usedIn.join(', ')}</Row>
          <Row label="File size">{formatBytes(item.sizeBytes)}</Row>
          <Row label="Recorded">{formatDate(item.recordedAt)}</Row>
          <Row label="Location">
            <span title={item.path}>{item.folder}</span>
          </Row>
        </dl>
      </Section>

      <ShotsSection item={item} />
      <TranscriptSection item={item} />
      <Section title="Tags">
        <TagEditor items={[item]} />
      </Section>

      <Section title="Collections">
        <CollectionPicker items={[item]} collections={collections} />
      </Section>

      {video === null ? null : (
        <Section title="Proxy">
          <p className="mb-1.5 text-neutral-400">
            {proxy?.status === 'ready'
              ? 'A proxy is ready for smooth preview.'
              : proxy?.status === 'pending'
                ? 'Creating proxy…'
                : proxy?.status === 'failed'
                  ? `Proxy failed: ${proxy.error ?? 'unknown error'}`
                  : item.proxyRecommended
                    ? 'Recommended: this format may not preview smoothly.'
                    : 'Not needed for this format, but available.'}
          </p>
          <ProxyControls items={[item]} />
        </Section>
      )}

      <Section title="File">
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            className={buttonClass}
            onClick={() => void call('media:reveal', { mediaId: item.id })}
          >
            Reveal in Finder
          </button>
          <button
            type="button"
            className={buttonClass}
            onClick={() => void call('media:regenerate', { mediaIds: [item.id] })}
          >
            Rebuild thumbnails
          </button>
          <button
            type="button"
            className={`${buttonClass} text-red-300`}
            onClick={() => void removeMedia([item.id])}
          >
            Remove from project
          </button>
        </div>
      </Section>
    </div>
  );
}

function MultipleMedia({
  items,
  collections,
}: {
  readonly items: readonly MediaItem[];
  readonly collections: readonly Collection[];
}): ReactElement {
  const totalUs = items.reduce((sum, item) => sum + item.info.durationUs, 0);
  const ids = items.map((item) => item.id);
  return (
    <div className="text-xs">
      <div className="flex items-center gap-2 px-3 py-2">
        <p className="flex-1 font-medium text-neutral-200">
          {items.length} items · {formatDuration(totalUs)}
        </p>
        <FavouriteButton items={items} />
      </div>
      <Section title="Transcription">
        <LanguagePicker items={items} />
      </Section>
      <Section title="Analysis">
        <BatchJobs items={items} />
      </Section>
      <Section title="Tags (added to all)">
        <TagEditor items={items} />
      </Section>
      <Section title="Collections">
        <CollectionPicker items={items} collections={collections} />
      </Section>
      <Section title="Proxies">
        <ProxyControls items={items} />
      </Section>
      <Section title="Files">
        <button
          type="button"
          className={`${buttonClass} text-red-300`}
          onClick={() => void removeMedia(ids)}
        >
          Remove {items.length} items from project
        </button>
      </Section>
    </div>
  );
}

/** Transcribe or analyse every selected clip in one go (each runs as its own background job). */
function BatchJobs({ items }: { readonly items: readonly MediaItem[] }): ReactElement {
  const speaking = transcribable(items);
  const footage = analysable(items);
  return (
    <div className="flex flex-wrap gap-1.5">
      <button
        type="button"
        className={buttonClass}
        disabled={speaking.length === 0}
        title={speaking.length === 0 ? 'None of these has sound' : undefined}
        onClick={() => void call('media:transcribe', { mediaIds: speaking.map((item) => item.id) })}
      >
        Transcribe {speaking.length}
      </button>
      <button
        type="button"
        className={buttonClass}
        disabled={footage.length === 0}
        title={footage.length === 0 ? 'None of these is video footage' : undefined}
        onClick={() =>
          void call('media:analyseShots', { mediaIds: footage.map((item) => item.id) })
        }
      >
        Analyse shots on {footage.length}
      </button>
    </div>
  );
}

function FavouriteButton({ items }: { readonly items: readonly MediaItem[] }): ReactElement {
  const all = items.every((item) => item.favourite);
  return (
    <button
      type="button"
      aria-pressed={all}
      aria-label={all ? 'Remove from favourites' : 'Add to favourites'}
      title={all ? 'Remove from favourites (F)' : 'Add to favourites (F)'}
      className={`text-base leading-none ${all ? 'text-amber-400' : 'text-neutral-600 hover:text-neutral-300'}`}
      onClick={() =>
        void applyEdit({
          type: 'media.setFavourite',
          changes: items.map((item) => ({ mediaId: item.id, favourite: !all })),
        })
      }
    >
      ★
    </button>
  );
}

function TagEditor({ items }: { readonly items: readonly MediaItem[] }): ReactElement {
  const [draft, setDraft] = useState('');
  // For multiple items, show tags that every item shares.
  const shared = (items[0]?.tags ?? []).filter((tag) =>
    items.every((item) => item.tags.includes(tag)),
  );

  const setFor = (change: (tags: readonly string[]) => string[]): void => {
    void applyEdit({
      type: 'media.setTags',
      changes: items.map((item) => ({ mediaId: item.id, tags: change(item.tags) })),
    });
  };

  const add = (): void => {
    const parsed = TagSchema.safeParse(draft);
    if (!parsed.success) {
      notify({ code: 'VALIDATION', message: parsed.error.issues[0]?.message ?? 'Invalid tag' });
      return;
    }
    setFor((tags) => [...tags, parsed.data]);
    setDraft('');
  };

  return (
    <div>
      <div className="flex flex-wrap gap-1">
        {shared.map((tag) => (
          <span
            key={tag}
            className="flex items-center gap-1 rounded-full bg-neutral-800 py-0.5 pr-1 pl-2 text-neutral-200"
          >
            {tag}
            <button
              type="button"
              aria-label={`Remove tag ${tag}`}
              className="text-neutral-500 hover:text-neutral-200"
              onClick={() => {
                setFor((tags) => tags.filter((existing) => existing !== tag));
              }}
            >
              ×
            </button>
          </span>
        ))}
      </div>
      <input
        aria-label="Add tag"
        placeholder="Add tag and press Enter"
        value={draft}
        className="mt-1.5 w-full rounded border border-neutral-700 bg-neutral-950 px-2 py-1 outline-none focus:border-sky-600"
        onChange={(event) => {
          setDraft(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            add();
          }
        }}
      />
    </div>
  );
}

function CollectionPicker({
  items,
  collections,
}: {
  readonly items: readonly MediaItem[];
  readonly collections: readonly Collection[];
}): ReactElement {
  const [draft, setDraft] = useState('');
  const ids = items.map((item) => item.id);

  const create = (): void => {
    const parsed = CollectionNameSchema.safeParse(draft);
    if (!parsed.success) {
      notify({ code: 'VALIDATION', message: parsed.error.issues[0]?.message ?? 'Invalid name' });
      return;
    }
    void applyEdit({
      type: 'collection.create',
      collectionId: crypto.randomUUID(),
      name: parsed.data,
      mediaIds: ids,
    }).then((applied) => {
      if (applied) {
        setDraft('');
      }
    });
  };

  return (
    <div>
      {collections.length === 0 ? null : (
        <ul className="mb-1.5 flex flex-col gap-0.5">
          {collections.map((collection) => {
            const memberCount = ids.filter((id) => collection.mediaIds.includes(id)).length;
            const checked = memberCount === ids.length;
            return (
              <li key={collection.id}>
                <label className="flex items-center gap-2 text-neutral-300">
                  <input
                    type="checkbox"
                    checked={checked}
                    ref={(element) => {
                      if (element !== null) {
                        element.indeterminate = memberCount > 0 && !checked;
                      }
                    }}
                    onChange={() =>
                      void applyEdit(
                        checked
                          ? {
                              type: 'collection.removeMedia',
                              collectionId: collection.id,
                              mediaIds: ids,
                            }
                          : {
                              type: 'collection.addMedia',
                              collectionId: collection.id,
                              mediaIds: ids,
                            },
                      )
                    }
                  />
                  <span className="truncate">{collection.name}</span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      <input
        aria-label="New collection"
        placeholder="New collection and press Enter"
        value={draft}
        className="w-full rounded border border-neutral-700 bg-neutral-950 px-2 py-1 outline-none focus:border-sky-600"
        onChange={(event) => {
          setDraft(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            create();
          }
        }}
      />
    </div>
  );
}

function ProxyControls({ items }: { readonly items: readonly MediaItem[] }): ReactElement {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  useEffect(() => {
    void call('settings:get', {}).then((result) => {
      if (result.ok) {
        setSettings(result.value);
      }
    });
  }, []);
  const videos = items.filter((item) => item.kind === 'video');
  const anyReady = videos.some((item) => item.derived.proxy?.status === 'ready');

  return (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        className={buttonClass}
        disabled={videos.length === 0}
        onClick={() =>
          void call('media:createProxies', { mediaIds: videos.map((item) => item.id) })
        }
      >
        {anyReady ? 'Recreate proxy' : 'Create proxy'}
      </button>
      <select
        aria-label="Proxy size"
        value={settings?.proxyHeight ?? 720}
        className="rounded border border-neutral-700 bg-neutral-950 px-1 py-1"
        onChange={(event) => {
          const height = PROXY_HEIGHTS.find((value) => String(value) === event.target.value);
          if (height !== undefined) {
            void call('settings:update', { proxyHeight: height }).then((result) => {
              if (result.ok) {
                setSettings(result.value);
              }
            });
          }
        }}
      >
        {PROXY_HEIGHTS.map((height) => (
          <option key={height} value={height}>
            {height}p
          </option>
        ))}
      </select>
    </div>
  );
}

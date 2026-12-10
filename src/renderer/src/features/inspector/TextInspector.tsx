import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';

import { toFrames } from '../../../../shared/brand';
import { TEXT_ANIMATIONS_IN, TEXT_ANIMATIONS_OUT } from '../../../../shared/model/timeline';
import type { TextItem, TextStyle } from '../../../../shared/model/timeline';
import { FONTS, TEXT_STYLES } from '../../../../shared/text/styles';
import type { SavedTextStyle } from '../../../../shared/text/styles';
import { call, inform } from '../../state/store';
import { sendTimelineCommand } from '../timeline/run-action';

const field =
  'rounded border border-neutral-700 bg-neutral-950 px-1.5 py-1 text-xs text-neutral-200';
const row = 'flex items-center justify-between gap-2 py-0.5 text-xs text-neutral-400';
const ANIMATION_NAMES: Readonly<Record<string, string>> = {
  none: 'None',
  fade: 'Fade',
  slide: 'Slide',
  pop: 'Pop',
  typewriter: 'Typewriter',
};

/** Words, style, timing and animation of one text item; each change is one undoable edit. */
export function TextInspector({ item }: { readonly item: TextItem }): ReactElement {
  const send = (next: TextItem): void => {
    sendTimelineCommand({ type: 'text.update', sequenceId: item.sequenceId, item: next });
  };
  const style = (changes: Partial<TextStyle>): void => {
    send({ ...item, style: { ...item.style, ...changes } });
  };
  const s = item.style;
  const [saved, setSaved] = useState<readonly SavedTextStyle[]>([]);
  const [naming, setNaming] = useState<string | null>(null);
  useEffect(() => {
    void call('textStyles:list', {}).then((result) => {
      if (result.ok) {
        setSaved(result.value);
      }
    });
  }, []);
  return (
    <div className="p-3" data-testid="text-inspector">
      <p className="mb-2 text-sm text-neutral-100">Text</p>
      <textarea
        aria-label="Words"
        className={`${field} h-16 w-full resize-none`}
        // Keyed so an undo shows the committed words.
        key={item.content}
        defaultValue={item.content}
        maxLength={500}
        onBlur={(event) => {
          const content = event.target.value.trim();
          if (content !== '' && content !== item.content) {
            send({ ...item, content });
          }
        }}
      />
      <label className={row}>
        Style
        <select
          aria-label="Text style"
          className={field}
          value=""
          onChange={(event) => {
            const value = event.target.value;
            const preset =
              TEXT_STYLES.find((candidate) => candidate.id === value)?.style ??
              saved.find((candidate) => `saved:${candidate.id}` === value)?.style;
            if (preset !== undefined) {
              send({ ...item, style: preset });
            }
          }}
        >
          <option value="">Apply a style…</option>
          <optgroup label="Built in">
            {TEXT_STYLES.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.name}
              </option>
            ))}
          </optgroup>
          {saved.length > 0 ? (
            <optgroup label="Your styles">
              {saved.map((style) => (
                <option key={style.id} value={`saved:${style.id}`}>
                  {style.name}
                </option>
              ))}
            </optgroup>
          ) : null}
        </select>
        <button
          type="button"
          className="rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-800"
          title="Save this look to reuse in any project — e.g. after matching a reference's titles"
          onClick={() => {
            setNaming('');
          }}
        >
          Save style…
        </button>
      </label>
      {naming === null ? null : (
        <form
          className="flex gap-2 py-0.5"
          onSubmit={(event) => {
            event.preventDefault();
            const name = naming.trim();
            if (name === '') {
              return;
            }
            void call('textStyles:save', { name, style: item.style }).then((result) => {
              if (result.ok) {
                setSaved([...saved, result.value]);
                setNaming(null);
                inform(`Saved the text style “${result.value.name}”.`);
              }
            });
          }}
        >
          <input
            aria-label="Style name"
            autoFocus
            maxLength={60}
            className={`${field} min-w-0 flex-1`}
            placeholder="e.g. Forest titles"
            value={naming}
            onChange={(event) => {
              setNaming(event.target.value);
            }}
          />
          <button type="submit" className={`${field} hover:bg-neutral-800`}>
            Save
          </button>
        </form>
      )}
      {saved.length > 0 ? (
        <details className="py-0.5 text-xs text-neutral-500">
          <summary className="cursor-pointer">Manage your styles</summary>
          <ul>
            {saved.map((style) => (
              <li key={style.id} className="flex items-center justify-between py-0.5">
                <span className="truncate text-neutral-300">{style.name}</span>
                <button
                  type="button"
                  aria-label={`Delete style ${style.name}`}
                  className="px-1 text-neutral-500 hover:text-white"
                  onClick={() => {
                    void call('textStyles:delete', { id: style.id }).then((result) => {
                      if (result.ok) {
                        setSaved(saved.filter((other) => other.id !== style.id));
                      }
                    });
                  }}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <label className={row}>
        Font
        <select
          aria-label="Font"
          className={field}
          value={s.font}
          onChange={(event) => {
            style({ font: event.target.value });
          }}
        >
          {FONTS.map((font) => (
            <option key={font} value={font} style={{ fontFamily: font }}>
              {font}
            </option>
          ))}
        </select>
      </label>
      <label className={row}>
        Size
        <input
          aria-label="Text size"
          type="range"
          min={0.02}
          max={0.2}
          step={0.005}
          key={`size:${String(s.size)}`}
          defaultValue={s.size}
          className="flex-1 accent-sky-500"
          onPointerUp={(event) => {
            style({ size: Number(event.currentTarget.value) });
          }}
        />
      </label>
      <div className={row}>
        Colour
        <span className="flex items-center gap-2">
          <input
            aria-label="Text colour"
            type="color"
            value={s.colour}
            onChange={(event) => {
              style({ colour: event.target.value });
            }}
          />
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={s.weight >= 700}
              onChange={(event) => {
                style({ weight: event.target.checked ? 700 : 400 });
              }}
            />
            Bold
          </label>
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={s.uppercase}
              onChange={(event) => {
                style({ uppercase: event.target.checked });
              }}
            />
            AA
          </label>
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={s.shadow}
              onChange={(event) => {
                style({ shadow: event.target.checked });
              }}
            />
            Shadow
          </label>
        </span>
      </div>
      <div className={row}>
        Box
        <span className="flex items-center gap-2">
          <input
            aria-label="Box colour"
            type="color"
            value={s.box}
            onChange={(event) => {
              style({ box: event.target.value });
            }}
          />
          <input
            aria-label="Box opacity"
            type="range"
            min={0}
            max={1}
            step={0.05}
            key={`box:${String(s.boxOpacity)}`}
            defaultValue={s.boxOpacity}
            className="w-24 accent-sky-500"
            onPointerUp={(event) => {
              style({ boxOpacity: Number(event.currentTarget.value) });
            }}
          />
        </span>
      </div>
      <div className={row}>
        Outline
        <span className="flex items-center gap-2">
          <input
            aria-label="Outline colour"
            type="color"
            value={s.outlineColour}
            onChange={(event) => {
              style({ outlineColour: event.target.value });
            }}
          />
          <input
            aria-label="Outline width"
            type="range"
            min={0}
            max={0.3}
            step={0.01}
            key={`outline:${String(s.outline)}`}
            defaultValue={s.outline}
            className="w-24 accent-sky-500"
            onPointerUp={(event) => {
              style({ outline: Number(event.currentTarget.value) });
            }}
          />
        </span>
      </div>
      <div className={row}>
        Align
        <span className="flex gap-1">
          {(['left', 'center', 'right'] as const).map((align) => (
            <button
              key={align}
              type="button"
              aria-pressed={s.align === align}
              className={`rounded px-1.5 py-0.5 ${s.align === align ? 'bg-neutral-700 text-white' : 'hover:bg-neutral-800'}`}
              onClick={() => {
                style({ align });
              }}
            >
              {align === 'left' ? 'Left' : align === 'center' ? 'Centre' : 'Right'}
            </button>
          ))}
        </span>
      </div>
      {(['x', 'y'] as const).map((axis) => (
        <label key={axis} className={row}>
          {axis === 'x' ? 'Across' : 'Down'}
          <input
            aria-label={axis === 'x' ? 'Text across' : 'Text down'}
            type="range"
            min={0}
            max={1}
            step={0.01}
            key={`${axis}:${String(s[axis])}`}
            defaultValue={s[axis]}
            className="flex-1 accent-sky-500"
            onPointerUp={(event) => {
              style({ [axis]: Number(event.currentTarget.value) });
            }}
          />
        </label>
      ))}
      <div className={row}>
        Corner pin
        <span className="flex items-center gap-2">
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              aria-label="Corner pin"
              checked={item.corners !== null}
              onChange={(event) => {
                if (!event.target.checked) {
                  send({ ...item, corners: null });
                  return;
                }
                // Start from a flat rectangle around the text; drag the corners in the viewer.
                const halfWidth = s.maxWidth * 0.35;
                const halfHeight = s.size * 0.9;
                send({
                  ...item,
                  corners: [
                    {
                      frame: toFrames(0),
                      corners: [
                        { x: s.x - halfWidth, y: s.y - halfHeight },
                        { x: s.x + halfWidth, y: s.y - halfHeight },
                        { x: s.x + halfWidth, y: s.y + halfHeight },
                        { x: s.x - halfWidth, y: s.y + halfHeight },
                      ],
                    },
                  ],
                });
              }}
            />
            On
          </label>
          {item.corners === null ? null : (
            <span className="text-[11px] text-neutral-500">
              {item.corners.length} keyframe{item.corners.length === 1 ? '' : 's'} — drag the
              corners in the viewer
            </span>
          )}
        </span>
      </div>
      <div className={row}>
        Animate
        <span className="flex items-center gap-1">
          <select
            aria-label="Animation in"
            className={field}
            value={item.animation.in}
            onChange={(event) => {
              const value = TEXT_ANIMATIONS_IN.find((name) => name === event.target.value);
              if (value !== undefined) {
                send({ ...item, animation: { ...item.animation, in: value } });
              }
            }}
          >
            {TEXT_ANIMATIONS_IN.map((name) => (
              <option key={name} value={name}>
                In: {ANIMATION_NAMES[name]}
              </option>
            ))}
          </select>
          <select
            aria-label="Animation out"
            className={field}
            value={item.animation.out}
            onChange={(event) => {
              const value = TEXT_ANIMATIONS_OUT.find((name) => name === event.target.value);
              if (value !== undefined) {
                send({ ...item, animation: { ...item.animation, out: value } });
              }
            }}
          >
            {TEXT_ANIMATIONS_OUT.map((name) => (
              <option key={name} value={name}>
                Out: {ANIMATION_NAMES[name]}
              </option>
            ))}
          </select>
          <input
            aria-label="Animation frames"
            type="number"
            min={1}
            max={120}
            className={`${field} w-12`}
            key={`frames:${String(item.animation.frames)}`}
            defaultValue={item.animation.frames}
            onBlur={(event) => {
              const frames = Math.min(120, Math.max(1, Math.round(Number(event.target.value))));
              if (Number.isFinite(frames) && frames !== item.animation.frames) {
                send({ ...item, animation: { ...item.animation, frames: toFrames(frames) } });
              }
            }}
          />
        </span>
      </div>
    </div>
  );
}

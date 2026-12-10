import { describe, expect, it } from 'vitest';

import { partialPath } from '../../src/main/export/export-service';
import {
  EXPORT_PRESETS,
  ExportSettingsSchema,
  exportWarnings,
  settingsFor,
} from '../../src/shared/export/settings';

const vertical = { width: 1080, height: 1920, frameRate: { num: 30, den: 1 } };
const preset = (id: string): (typeof EXPORT_PRESETS)[number] => {
  const found = EXPORT_PRESETS.find((candidate) => candidate.id === id);
  if (found === undefined) {
    throw new Error(id);
  }
  return found;
};

describe('export settings', () => {
  it('has the presets the spec asks for, all valid, keeping the sequence frame rate', () => {
    expect(EXPORT_PRESETS.map((p) => p.name)).toEqual([
      'Match sequence',
      'YouTube 4K',
      'YouTube 1080p',
      'YouTube Shorts',
      'Instagram Reels',
      'TikTok',
    ]);
    for (const p of EXPORT_PRESETS) {
      const settings = settingsFor(p, vertical);
      expect(ExportSettingsSchema.safeParse(settings).success).toBe(true);
      expect(settings.frameRate).toEqual(vertical.frameRate);
    }
    expect(settingsFor(preset('sequence'), vertical)).toMatchObject({ width: 1080, height: 1920 });
  });

  it('warns before upscaling or letterboxing, and not otherwise', () => {
    expect(exportWarnings(settingsFor(preset('reels'), vertical), vertical)).toEqual([]);
    const upscaled = exportWarnings(settingsFor(preset('youtube-4k'), vertical), vertical);
    expect(upscaled.join(' ')).toMatch(/upscaled/);
    expect(upscaled.join(' ')).toMatch(/letterboxed/);
  });

  it('writes beside the chosen file, then renames', () => {
    expect(partialPath('/Users/me/Movies/Forest walk.mp4')).toBe(
      '/Users/me/Movies/Forest walk.partial.mp4',
    );
  });
});

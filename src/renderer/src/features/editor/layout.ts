/** Editor panel sizes. UI-only state, persisted per viewer in localStorage. */
import { z } from 'zod';

export const PanelSizesSchema = z
  .object({
    mediaWidth: z.number(),
    rightWidth: z.number(),
    timelineHeight: z.number(),
    assistantHeight: z.number(),
  })
  .readonly();
export type PanelSizes = z.infer<typeof PanelSizesSchema>;

export const DEFAULT_PANEL_SIZES: PanelSizes = {
  mediaWidth: 300,
  rightWidth: 320,
  timelineHeight: 280,
  assistantHeight: 200,
};

export const PANEL_LIMITS = {
  mediaWidth: { min: 200, max: 560 },
  rightWidth: { min: 240, max: 560 },
  timelineHeight: { min: 140, max: 640 },
  assistantHeight: { min: 120, max: 640 },
} as const satisfies Record<keyof PanelSizes, { min: number; max: number }>;

const STORAGE_KEY = 'editor.panelSizes.v2';

export function clampSize(key: keyof PanelSizes, value: number): number {
  const { min, max } = PANEL_LIMITS[key];
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function loadPanelSizes(): PanelSizes {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) {
      return DEFAULT_PANEL_SIZES;
    }
    const parsed = PanelSizesSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : DEFAULT_PANEL_SIZES;
  } catch {
    return DEFAULT_PANEL_SIZES;
  }
}

export function savePanelSizes(sizes: PanelSizes): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(sizes));
  } catch {
    // Storage unavailable: sizes simply aren't remembered.
  }
}

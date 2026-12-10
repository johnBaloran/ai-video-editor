/** Tailwind classes per marker colour (full class names so Tailwind keeps them). */
import type { MarkerColour } from '../../../../shared/model/timeline';

export const MARKER_CLASSES: Readonly<
  Record<MarkerColour, { readonly fill: string; readonly band: string }>
> = {
  amber: { fill: 'bg-amber-400', band: 'bg-amber-400/10' },
  sky: { fill: 'bg-sky-400', band: 'bg-sky-400/10' },
  emerald: { fill: 'bg-emerald-400', band: 'bg-emerald-400/10' },
  rose: { fill: 'bg-rose-400', band: 'bg-rose-400/10' },
  violet: { fill: 'bg-violet-400', band: 'bg-violet-400/10' },
};

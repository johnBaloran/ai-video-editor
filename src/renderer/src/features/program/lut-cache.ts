/**
 * Imported LUTs for the preview: fetched from the project on first use and kept. Until one has
 * arrived it's skipped (the grade shows without it), then the viewer redraws with it.
 */
import type { CubeLut } from '../../../../shared/colour/cube';
import type { LutSource } from '../../../../shared/colour/grade';
import { call } from '../../state/store';

export class LutCache {
  private readonly luts = new Map<string, CubeLut>();
  private readonly loading = new Set<string>();
  /** Changes whenever a LUT arrives, so compiled grades know to rebuild. */
  version = 0;

  constructor(private readonly onLoaded: () => void) {}

  readonly source: LutSource = (id) => {
    const lut = this.luts.get(id);
    if (lut === undefined && !this.loading.has(id)) {
      this.loading.add(id);
      void call('luts:data', { id }).then((result) => {
        this.loading.delete(id);
        if (result.ok) {
          this.luts.set(id, {
            title: null,
            size: result.value.size,
            data: Float32Array.from(result.value.values),
          });
          this.version++;
          this.onLoaded();
        }
      });
    }
    return lut;
  };
}

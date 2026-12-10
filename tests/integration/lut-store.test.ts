import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterAll, describe, expect, it } from 'vitest';

import { getLut, importLut, listLuts } from '../../src/main/colour/lut-store';
import { migrate } from '../../src/main/db/migrate';
import { PROJECT_MIGRATIONS } from '../../src/main/db/migrations';

const temp = mkdtempSync(join(tmpdir(), 'ave-luts-'));
afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

describe('imported LUTs', () => {
  it('are stored in the project, listed and read back exactly; the file is untouched', async () => {
    const db = new DatabaseSync(':memory:');
    expect(migrate(db, PROJECT_MIGRATIONS, 'project').ok).toBe(true);
    const size = 5;
    const lines = ['LUT_3D_SIZE 5'];
    for (let b = 0; b < size; b++) {
      for (let g = 0; g < size; g++) {
        for (let r = 0; r < size; r++) {
          lines.push(`${String(r / 4)} ${String(g / 4)} ${String((b / 4) * 0.5)}`);
        }
      }
    }
    const path = join(temp, 'Warm Night.cube');
    writeFileSync(path, lines.join('\n'));
    const before = readFileSync(path);

    const imported = await importLut(db, path);
    expect(imported.ok && imported.value.name).toBe('Warm Night');
    expect(listLuts(db).map((lut) => [lut.name, lut.size])).toEqual([['Warm Night', 5]]);
    const id = imported.ok ? imported.value.id : '';
    const lut = getLut(db, id);
    expect(lut?.size).toBe(5);
    expect(lut?.data.length).toBe(5 ** 3 * 3);
    expect(lut?.data[lut.data.length - 1]).toBeCloseTo(0.5, 6);
    expect(readFileSync(path).equals(before)).toBe(true);

    writeFileSync(join(temp, 'bad.cube'), 'LUT_3D_SIZE 5\n0 0 0');
    expect((await importLut(db, join(temp, 'bad.cube'))).ok).toBe(false);
    expect(listLuts(db)).toHaveLength(1);
    db.close();
  });
});

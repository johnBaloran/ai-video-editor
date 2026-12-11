/**
 * One folder per end-to-end run holds every temporary folder the tests make (projects, exports,
 * generated media, app data), so the whole run is removed afterwards. Leftovers from a run that
 * was killed before it could clean up are removed here first.
 */
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const RUN_PREFIX = 'ave-e2e-run-';

export default function globalSetup(): () => void {
  for (const name of readdirSync(tmpdir())) {
    if (name.startsWith(RUN_PREFIX)) {
      rmSync(join(tmpdir(), name), { recursive: true, force: true });
    }
  }
  const root = mkdtempSync(join(tmpdir(), RUN_PREFIX));
  process.env['AVE_E2E_TMP'] = root;
  // Playwright runs the returned function as the global teardown.
  return () => {
    rmSync(root, { recursive: true, force: true });
  };
}

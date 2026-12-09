/**
 * Guards the type-safety rules themselves (ADR-0007): if someone loosens eslint.config.mjs,
 * this test fails. Each probe is written next to real source (so path-based boundary rules and
 * typed linting apply), linted, then deleted.
 */
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ESLint } from 'eslint';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '../..');
const PROBE_NAME = '__lint-guard__.ts';

interface Probe {
  readonly dir: string;
  readonly code: string;
  readonly expectedRule: string;
}

const PROBES: Readonly<Record<string, Probe>> = {
  any: {
    dir: 'src/shared',
    code: 'export const a: any = 1;\n',
    expectedRule: '@typescript-eslint/no-explicit-any',
  },
  'type assertion': {
    dir: 'src/shared',
    code: 'export const b = 1 as unknown;\n',
    expectedRule: '@typescript-eslint/consistent-type-assertions',
  },
  'non-null assertion': {
    dir: 'src/shared',
    code: 'export function c(m: Map<string, number>): number {\n  return m.get("k")!;\n}\n',
    expectedRule: '@typescript-eslint/no-non-null-assertion',
  },
  'ts-ignore': {
    dir: 'src/shared',
    code: '// @ts-ignore\nexport const d = 1;\n',
    expectedRule: '@typescript-eslint/ban-ts-comment',
  },
  enum: {
    dir: 'src/shared',
    code: 'export enum E {\n  A,\n}\n',
    expectedRule: 'no-restricted-syntax',
  },
  'number truthiness (frame 0 bug)': {
    dir: 'src/shared',
    code: 'export function f(start: number): boolean {\n  if (start) {\n    return true;\n  }\n  return false;\n}\n',
    expectedRule: '@typescript-eslint/strict-boolean-expressions',
  },
  'non-exhaustive switch': {
    dir: 'src/shared',
    code: "export function g(k: 'a' | 'b'): number {\n  switch (k) {\n    case 'a':\n      return 1;\n  }\n  return 0;\n}\n",
    expectedRule: '@typescript-eslint/switch-exhaustiveness-check',
  },
  'missing return type on export': {
    dir: 'src/shared',
    code: 'export function h() {\n  return 1;\n}\n',
    expectedRule: '@typescript-eslint/explicit-module-boundary-types',
  },
  'floating promise': {
    dir: 'src/shared',
    code: 'export function j(): void {\n  Promise.resolve(1);\n}\n',
    expectedRule: '@typescript-eslint/no-floating-promises',
  },
  'bare eslint-disable': {
    dir: 'src/shared',
    code: '/* eslint-disable */\nexport const k = 1;\n',
    expectedRule: '@eslint-community/eslint-comments/no-unlimited-disable',
  },
  'shared imports node': {
    dir: 'src/shared',
    code: "import { join } from 'node:path';\nexport const l = join;\n",
    expectedRule: 'no-restricted-imports',
  },
  'renderer imports electron': {
    dir: 'src/renderer/src',
    code: "import { app } from 'electron';\nexport const m = app;\n",
    expectedRule: 'no-restricted-imports',
  },
  'main imports renderer': {
    dir: 'src/main',
    code: "import { App } from '../renderer/src/App';\nexport const n = App;\n",
    expectedRule: 'no-restricted-imports',
  },
};

const written: string[] = [];

afterAll(() => {
  for (const path of written) {
    rmSync(path, { force: true });
  }
});

async function ruleIdsFor(probe: Probe): Promise<string[]> {
  const path = join(ROOT, probe.dir, PROBE_NAME);
  written.push(path);
  writeFileSync(path, probe.code);
  try {
    const eslint = new ESLint({ cwd: ROOT });
    const [result] = await eslint.lintFiles([path]);
    return (result?.messages ?? []).flatMap((message) =>
      message.ruleId === null ? [] : [message.ruleId],
    );
  } finally {
    rmSync(path, { force: true });
  }
}

describe('lint guard: banned patterns are rejected', () => {
  for (const [name, probe] of Object.entries(PROBES)) {
    it(`rejects ${name}`, async () => {
      expect(await ruleIdsFor(probe)).toContain(probe.expectedRule);
    }, 60_000);
  }
});

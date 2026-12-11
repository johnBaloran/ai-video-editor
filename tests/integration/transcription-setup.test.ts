import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { ModelStore } from '../../src/main/transcription/model-store';
import { parseWhisperVersion, whisperDirs } from '../../src/main/transcription/whisper-discovery';
import type { WhisperModel } from '../../src/shared/transcription';
import { WHISPER_MODELS } from '../../src/shared/transcription';

const temp = mkdtempSync(join(tmpdir(), 'ave-models-'));
afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

const payload = Buffer.alloc(300_000, 7);
const tiny: WhisperModel = {
  id: 'tiny-test',
  label: 'test',
  file: 'ggml-test.bin',
  bytes: payload.length,
  sha256: createHash('sha256').update(payload).digest('hex'),
};

/** A stand-in for Hugging Face: serves `body` in chunks. */
function server(body: Buffer, status = 200): typeof fetch {
  return () =>
    Promise.resolve(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (let at = 0; at < body.length; at += 65_536) {
              controller.enqueue(new Uint8Array(body.subarray(at, at + 65_536)));
            }
            controller.close();
          },
        }),
        { status },
      ),
    );
}

describe('finding whisper.cpp', () => {
  it('reads its version and also looks in ~/.local/bin', () => {
    expect(parseWhisperVersion('whisper.cpp version: 1.9.6-dev\n')).toBe('1.9.6-dev');
    expect(parseWhisperVersion('nothing here')).toBeNull();
    expect(whisperDirs('/usr/bin', '/Users/me')).toEqual([
      '/usr/bin',
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/Users/me/.local/bin',
    ]);
    expect(whisperDirs(undefined)).toContain(join(homedir(), '.local', 'bin'));
  });

  it('knows the published size and fingerprint of every model it offers', () => {
    for (const model of WHISPER_MODELS) {
      expect(model.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(model.bytes).toBeGreaterThan(100_000_000);
    }
  });
});

describe('the speech model download', () => {
  it('keeps a download that matches its fingerprint, with progress', async () => {
    const dir = join(temp, 'good');
    const store = new ModelStore(dir, server(payload), [tiny]);
    const progress: number[] = [];
    const result = await store.download(tiny, new AbortController().signal, (f) =>
      progress.push(f),
    );
    expect(result.ok).toBe(true);
    expect(store.ready(tiny)).toBe(true);
    expect(progress.at(-1)).toBe(1);
    expect(readdirSync(dir)).toEqual(['ggml-test.bin']);
  });

  it('deletes a download that is altered, too big, refused, or cancelled', async () => {
    const altered = Buffer.from(payload);
    altered[1000] = 8;
    for (const [name, send] of [
      ['altered', server(altered)],
      ['too-big', server(Buffer.concat([payload, Buffer.alloc(10)]))],
      ['refused', server(Buffer.alloc(0), 404)],
    ] as const) {
      const dir = join(temp, name);
      const store = new ModelStore(dir, send, [tiny]);
      const result = await store.download(tiny, new AbortController().signal, () => undefined);
      expect(result.ok, name).toBe(false);
      expect(store.ready(tiny), name).toBe(false);
      expect(existsSync(dir) ? readdirSync(dir) : [], name).toEqual([]);
    }
    const controller = new AbortController();
    const cancelled = new ModelStore(join(temp, 'cancelled'), server(payload), [tiny]);
    const result = await cancelled.download(tiny, controller.signal, () => {
      controller.abort();
    });
    // Cancelling mid-way never leaves a partial file behind (it may finish the last chunk).
    expect(readdirSync(join(temp, 'cancelled')).filter((f) => f.includes('partial'))).toEqual([]);
    expect(typeof result.ok).toBe('boolean');
  });

  it('uses a model file chosen by hand only if it is the published one', async () => {
    const good = join(temp, 'chosen.bin');
    writeFileSync(good, payload);
    const store = new ModelStore(join(temp, 'adopted'), server(payload), [tiny]);
    const adopted = await store.adopt(good, new AbortController().signal);
    expect(adopted.ok && adopted.value.id).toBe('tiny-test');
    expect(store.ready(tiny)).toBe(true);
    const wrong = join(temp, 'wrong.bin');
    const changed = Buffer.from(payload);
    changed[5] = 1;
    writeFileSync(wrong, changed);
    const rejected = await new ModelStore(join(temp, 'rejected'), server(payload), [tiny]).adopt(
      wrong,
      new AbortController().signal,
    );
    expect(rejected.ok).toBe(false);
    const unknown = join(temp, 'unknown.bin');
    writeFileSync(unknown, Buffer.alloc(12));
    const notModel = await store.adopt(unknown, new AbortController().signal);
    expect(notModel.ok ? '' : notModel.error.message).toMatch(/isn’t one of the speech models/);
  });
});

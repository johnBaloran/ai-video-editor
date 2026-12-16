import { existsSync, mkdtempSync, renameSync, rmSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { AssistantSocket, bridgeCommand } from '../../src/main/ai/assistant-socket';
import { ok } from '../../src/shared/result';

const temp = mkdtempSync(join(tmpdir(), 'ave-sock-'));
afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

/** Sends lines, collects one reply per line. */
function exchange(path: string, lines: readonly string[]): Promise<unknown[]> {
  return new Promise((resolve) => {
    const replies: unknown[] = [];
    const socket = connect(path, () => {
      socket.write(lines.map((line) => `${line}\n`).join(''));
    });
    let buffered = '';
    socket.on('data', (chunk: Buffer) => {
      buffered += chunk.toString();
      const parts = buffered.split('\n');
      buffered = parts.pop() ?? '';
      for (const part of parts) {
        replies.push(JSON.parse(part));
      }
      if (replies.length === lines.length) {
        socket.end();
        resolve(replies);
      }
    });
    // The app hanging up (e.g. on an oversized request) ends the exchange with what came back.
    socket.on('error', () => {
      resolve(replies);
    });
    socket.on('close', () => {
      resolve(replies);
    });
  });
}

/** Whether anything answers on a socket path. */
function reachable(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(path);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      resolve(false);
    });
  });
}

/** Replies matched to requests by id (they can arrive in any order). */
const byId = (replies: unknown[]): unknown[] => [...replies].sort((a, b) => idOf(a) - idOf(b));
const idOf = (reply: unknown): number =>
  typeof reply === 'object' && reply !== null && 'id' in reply && typeof reply.id === 'number'
    ? reply.id
    : -1;

describe('the Claude Code bridge socket', () => {
  it('answers only requests with the right token, in a folder only this user can open', async () => {
    const dir = join(temp, 'a');
    const seen: string[] = [];
    const socket = new AssistantSocket(dir, (request) => {
      seen.push(request.method);
      return Promise.resolve(ok({ hello: request.method }));
    });
    await socket.start();
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(socket.tokenPath).mode & 0o777).toBe(0o600);
    expect(statSync(socket.socketPath).mode & 0o777).toBe(0o600);
    const token = socket.token();
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    const replies = await exchange(socket.socketPath, [
      JSON.stringify({ id: 1, token, method: 'project' }),
      JSON.stringify({ id: 2, token: 'f'.repeat(64), method: 'project' }),
      JSON.stringify({ id: 3, token, method: 'deleteEverything' }),
      'not json',
      JSON.stringify({ id: 4, token, method: 'project', extra: 'field' }),
    ]);
    expect(byId(replies)).toEqual([
      { id: 0, ok: false, error: { code: 'VALIDATION', message: 'Not JSON' } },
      { id: 1, ok: true, value: { hello: 'project' } },
      { id: 2, ok: false, error: { code: 'UNAUTHORISED', message: 'Wrong access token' } },
      { id: 3, ok: false, error: { code: 'VALIDATION', message: 'Invalid request' } },
      { id: 4, ok: false, error: { code: 'VALIDATION', message: 'Invalid request' } },
    ]);
    expect(seen).toEqual(['project']); // only the authorised, valid request reached the app
    await socket.stop();
    expect(existsSync(socket.socketPath)).toBe(false);
  });

  it('drops a connection that sends an oversized request', async () => {
    const socket = new AssistantSocket(join(temp, 'b'), () => Promise.resolve(ok(null)));
    await socket.start();
    const replies = await exchange(socket.socketPath, ['x'.repeat(1_100_000)]);
    expect(replies).toEqual([]);
    await socket.stop();
  });

  it('uses a short private path when the data folder’s is too long for a socket', async () => {
    const deep = join(temp, 'c'.repeat(60), 'd'.repeat(40));
    const socket = new AssistantSocket(deep, () => Promise.resolve(ok(null)));
    expect(Buffer.byteLength(socket.socketPath)).toBeLessThanOrEqual(104);
    expect(socket.tokenPath.startsWith(deep)).toBe(true);
    await socket.start();
    const replies = await exchange(socket.socketPath, [
      JSON.stringify({ id: 9, token: socket.token(), method: 'media' }),
    ]);
    expect(replies).toEqual([{ id: 9, ok: true, value: null }]);
    await socket.stop();
    expect(existsSync(dirname(socket.socketPath))).toBe(false); // nothing left in the temp folder
  });

  it('a second copy of the app can neither take over nor remove the first one’s connection', async () => {
    const dir = join(temp, 'twice');
    const first = new AssistantSocket(dir, () => Promise.resolve(ok(null)));
    const second = new AssistantSocket(dir, () => Promise.resolve(ok(null)));
    expect((await first.start()).ok).toBe(true);
    const refused = await second.start();
    expect(refused.ok ? '' : refused.error.message).toMatch(/Another copy/);
    await second.stop(); // the second copy quitting
    expect(await reachable(first.socketPath)).toBe(true);
    expect(first.listening()).toBe(true);
    await first.stop();
    expect(existsSync(first.socketPath)).toBe(false);
  });

  it('notices its socket file has gone, and reopens it when switched on again', async () => {
    const socket = new AssistantSocket(join(temp, 'gone'), () => Promise.resolve(ok(null)));
    await socket.start();
    rmSync(socket.socketPath);
    expect(socket.listening()).toBe(false);
    expect(await reachable(socket.socketPath)).toBe(false);
    expect((await socket.start()).ok).toBe(true);
    expect(socket.listening()).toBe(true);
    expect(await reachable(socket.socketPath)).toBe(true);
    await socket.stop();
  });

  it('replaces a stale socket file left by a crash', async () => {
    const dir = join(temp, 'stale');
    const crashed = new AssistantSocket(dir, () => Promise.resolve(ok(null)));
    await crashed.start();
    const path = crashed.socketPath;
    // Simulate a crash: the server goes away without removing its file.
    const copy = `${path}.kept`;
    renameSync(path, copy);
    await crashed.stop();
    renameSync(copy, path);
    expect(existsSync(path)).toBe(true);
    const next = new AssistantSocket(dir, () => Promise.resolve(ok(null)));
    expect((await next.start()).ok).toBe(true);
    expect(await reachable(path)).toBe(true);
    await next.stop();
  });

  it('builds a registration command with every path quoted', () => {
    expect(bridgeCommand('/A b/Electron', "/it's/mcp-bridge.js", '/s.sock', '/t')).toBe(
      "claude mcp add ai-video-editor -- env ELECTRON_RUN_AS_NODE=1 '/A b/Electron' '/it'\\''s/mcp-bridge.js' --socket '/s.sock' --token '/t'",
    );
  });
});

/**
 * The app's end of the Claude Code bridge: a Unix socket inside a private folder (0700) in the
 * app's data, open only while the user allows it. Each line is one request; each must carry the
 * access token (compared in constant time) and pass validation before anything runs.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { connect, createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { BridgeRequestSchema, MAX_LINE_BYTES } from '../../shared/ai/bridge-protocol';
import type { BridgeRequest, BridgeResponse } from '../../shared/ai/bridge-protocol';
import { appError } from '../../shared/errors';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';

export type BridgeHandler = (request: BridgeRequest) => Promise<Result<unknown>>;

export class AssistantSocket {
  private server: Server | null = null;
  /** The socket file this app made (its inode): only that one is ever removed. */
  private inode: number | null = null;
  private readonly sockets = new Set<Socket>();

  constructor(
    private readonly dir: string,
    private readonly handle: BridgeHandler,
  ) {}

  /**
   * In the app's data folder — unless that path is too long for a Unix socket (macOS allows about
   * 104 bytes), then in this user's private temp folder.
   */
  get socketPath(): string {
    const preferred = join(this.dir, 'assistant.sock');
    if (Buffer.byteLength(preferred) <= 100) {
      return preferred;
    }
    const id = createHash('sha256').update(this.dir).digest('hex').slice(0, 12);
    return join(tmpdir(), `ave-${id}`, 'assistant.sock');
  }

  get tokenPath(): string {
    return join(this.dir, 'token');
  }

  /**
   * Whether Claude Code can reach the app: the server is open and its socket file is still the one
   * it made (another copy of the app, or anything else, may have removed or replaced it).
   */
  listening(): boolean {
    return this.server !== null && this.ownsFile();
  }

  private ownsFile(): boolean {
    try {
      return this.inode !== null && statSync(this.socketPath).ino === this.inode;
    } catch {
      return false;
    }
  }

  /** The access token, made on first use (only this user can read it). */
  token(): string {
    this.ensureDir();
    if (!existsSync(this.tokenPath)) {
      writeFileSync(this.tokenPath, randomBytes(32).toString('hex'), { mode: 0o600 });
    }
    return readFileSync(this.tokenPath, 'utf8').trim();
  }

  /** A new token: connected bridges must restart with it. */
  regenerateToken(): void {
    rmSync(this.tokenPath, { force: true });
    this.token();
  }

  /**
   * Opens the socket — or reopens it if its file has gone. Refuses to take over a socket another
   * copy of the app is still answering on.
   */
  async start(): Promise<Result<null>> {
    if (this.server !== null) {
      if (this.ownsFile()) {
        return ok(null);
      }
      await this.closeServer(); // its file was removed underneath it: open a fresh one
    }
    const token = Buffer.from(this.token());
    mkdirSync(dirname(this.socketPath), { recursive: true, mode: 0o700 });
    chmodSync(dirname(this.socketPath), 0o700);
    if (existsSync(this.socketPath)) {
      if (await answers(this.socketPath)) {
        return err(
          appError(
            'IO',
            'Another copy of the app is using the Claude Code connection — close it first',
          ),
        );
      }
      rmSync(this.socketPath, { force: true }); // a stale socket from a crash
    }
    const server = createServer((socket) => {
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
      let buffered = '';
      socket.on('data', (chunk: Buffer) => {
        buffered += chunk.toString('utf8');
        if (buffered.length > MAX_LINE_BYTES) {
          socket.destroy();
          return;
        }
        let newline = buffered.indexOf('\n');
        while (newline !== -1) {
          const line = buffered.slice(0, newline);
          buffered = buffered.slice(newline + 1);
          void this.answer(line, token).then((response) => {
            if (!socket.destroyed) {
              socket.write(`${JSON.stringify(response)}\n`);
            }
          });
          newline = buffered.indexOf('\n');
        }
      });
      socket.on('error', () => undefined);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(this.socketPath, () => {
          server.off('error', reject);
          resolve();
        });
      });
    } catch {
      return err(appError('INTERNAL', 'Couldn’t open the connection for Claude Code'));
    }
    chmodSync(this.socketPath, 0o600);
    this.inode = statSync(this.socketPath).ino;
    this.server = server;
    return ok(null);
  }

  async stop(): Promise<void> {
    // Files first, synchronously: this also runs as the app quits. Only this app's own socket
    // file is removed — never one another copy of the app has made since.
    if (this.ownsFile()) {
      rmSync(this.socketPath, { force: true });
    }
    const folder = dirname(this.socketPath);
    if (folder !== this.dir && existsSync(folder) && readdirSync(folder).length === 0) {
      rmSync(folder, { recursive: true, force: true }); // the short-path folder, once empty
    }
    await this.closeServer();
  }

  private async closeServer(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.inode = null;
    for (const socket of this.sockets) {
      socket.destroy();
    }
    if (server !== null) {
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    }
  }

  private ensureDir(): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    chmodSync(this.dir, 0o700);
  }

  private async answer(line: string, token: Buffer): Promise<BridgeResponse> {
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      return { id: 0, ok: false, error: { code: 'VALIDATION', message: 'Not JSON' } };
    }
    const parsed = BridgeRequestSchema.safeParse(json);
    if (!parsed.success) {
      const id =
        typeof json === 'object' && json !== null && 'id' in json && typeof json.id === 'number'
          ? json.id
          : 0;
      return { id, ok: false, error: { code: 'VALIDATION', message: 'Invalid request' } };
    }
    const request = parsed.data;
    const given = Buffer.from(request.token);
    if (given.length !== token.length || !timingSafeEqual(given, token)) {
      return {
        id: request.id,
        ok: false,
        error: { code: 'UNAUTHORISED', message: 'Wrong access token' },
      };
    }
    try {
      const result = await this.handle(request);
      return result.ok
        ? { id: request.id, ok: true, value: result.value }
        : {
            id: request.id,
            ok: false,
            error: { code: result.error.code, message: result.error.message },
          };
    } catch {
      return {
        id: request.id,
        ok: false,
        error: { code: 'INTERNAL', message: 'The app couldn’t answer that' },
      };
    }
  }
}

/** Whether something is answering on a socket file (another copy of the app). */
function answers(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(path);
    const done = (value: boolean): void => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(1000, () => {
      done(false);
    });
    socket.once('connect', () => {
      done(true);
    });
    socket.once('error', () => {
      done(false);
    });
  });
}

/** The command that registers the bridge with Claude Code (the app's Electron runs it as Node). */
export function bridgeCommand(
  electron: string,
  script: string,
  socket: string,
  token: string,
): string {
  const quote = (value: string): string => `'${value.replace(/'/g, "'\\''")}'`;
  return `claude mcp add ai-video-editor -- env ELECTRON_RUN_AS_NODE=1 ${quote(electron)} ${quote(script)} --socket ${quote(socket)} --token ${quote(token)}`;
}

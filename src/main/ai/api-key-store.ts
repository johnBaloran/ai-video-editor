/**
 * The Claude API key: encrypted with Electron's safeStorage (its encryption key lives in the
 * macOS Keychain) and stored only as ciphertext. Only main ever decrypts it; the renderer learns
 * just whether one is saved and its last four characters. Nothing here logs or returns the key.
 */
import type { AiStatus } from '../../shared/ai/status';
import { appError } from '../../shared/errors';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';

export interface KeyCrypto {
  readonly available: () => Promise<boolean>;
  readonly encrypt: (plain: string) => Promise<Buffer>;
  readonly decrypt: (cipher: Buffer) => Promise<string>;
}

export interface KeyPreferences {
  readonly cipher: () => string | undefined;
  readonly hint: () => string | undefined;
  readonly enabled: () => boolean;
  readonly save: (cipher: string | null, hint: string | null) => void;
}

export class ApiKeyStore {
  constructor(
    private readonly crypto: KeyCrypto,
    private readonly preferences: KeyPreferences,
  ) {}

  async status(): Promise<AiStatus> {
    const hint = this.preferences.hint();
    return {
      enabled: this.preferences.enabled(),
      hasKey: this.preferences.cipher() !== undefined,
      hint: hint ?? null,
      encryptionAvailable: await this.crypto.available(),
    };
  }

  /** Saves a key (already validated by the IPC schema). */
  async save(key: string): Promise<Result<AiStatus>> {
    if (!(await this.crypto.available())) {
      return err(
        appError('UNSUPPORTED', 'macOS can’t encrypt the key right now, so it wasn’t saved'),
      );
    }
    const cipher = await this.crypto.encrypt(key);
    this.preferences.save(cipher.toString('base64'), key.slice(-4));
    return ok(await this.status());
  }

  async remove(): Promise<AiStatus> {
    this.preferences.save(null, null);
    return this.status();
  }

  /** The key, for main-process use only (the Claude client). Null when none is saved. */
  async key(): Promise<Result<string | null>> {
    const cipher = this.preferences.cipher();
    if (cipher === undefined) {
      return ok(null);
    }
    try {
      return ok(await this.crypto.decrypt(Buffer.from(cipher, 'base64')));
    } catch {
      return err(
        appError('UNSUPPORTED', 'The saved API key couldn’t be unlocked — enter it again'),
      );
    }
  }
}

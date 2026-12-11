import { describe, expect, it } from 'vitest';

import { ApiKeyStore } from '../../src/main/ai/api-key-store';
import type { KeyCrypto } from '../../src/main/ai/api-key-store';
import { ApiKeySchema } from '../../src/shared/ai/status';
import { INVOKE_SCHEMAS } from '../../src/shared/ipc';

const KEY = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789-WXYZ';

/** Reversible stand-in for safeStorage (it isn't available outside Electron). */
function fakeCrypto(available = true): KeyCrypto {
  return {
    available: () => Promise.resolve(available),
    encrypt: (plain) => Promise.resolve(Buffer.from([...Buffer.from(plain)].map((b) => b ^ 0x5a))),
    decrypt: (cipher) => Promise.resolve(Buffer.from([...cipher].map((b) => b ^ 0x5a)).toString()),
  };
}

function memory(): {
  store: { cipher?: string; hint?: string };
  preferences: ConstructorParameters<typeof ApiKeyStore>[1];
} {
  const store: { cipher?: string; hint?: string } = {};
  return {
    store,
    preferences: {
      cipher: () => store.cipher,
      hint: () => store.hint,
      enabled: () => true,
      save: (cipher, hint) => {
        if (cipher === null || hint === null) {
          delete store.cipher;
          delete store.hint;
        } else {
          store.cipher = cipher;
          store.hint = hint;
        }
      },
    },
  };
}

describe('Claude API key store', () => {
  it('stores only ciphertext and a four-character hint, and gives the key back to main', async () => {
    const { store, preferences } = memory();
    const keys = new ApiKeyStore(fakeCrypto(), preferences);
    expect((await keys.status()).hasKey).toBe(false);
    const saved = await keys.save(KEY);
    expect(saved.ok && saved.value).toEqual({
      enabled: true,
      hasKey: true,
      hint: 'WXYZ',
      encryptionAvailable: true,
    });
    expect(store.cipher).toBeDefined();
    expect(store.cipher).not.toContain('sk-ant');
    expect(Buffer.from(store.cipher ?? '', 'base64').toString()).not.toContain('sk-ant');
    const key = await keys.key();
    expect(key.ok && key.value).toBe(KEY);
    // The status the renderer sees never contains the key.
    expect(JSON.stringify(await keys.status())).not.toContain('sk-ant');
  });

  it('removes the key, and refuses to save when macOS can’t encrypt', async () => {
    const { store, preferences } = memory();
    const keys = new ApiKeyStore(fakeCrypto(), preferences);
    await keys.save(KEY);
    expect((await keys.remove()).hasKey).toBe(false);
    expect(store.cipher).toBeUndefined();
    const blocked = new ApiKeyStore(fakeCrypto(false), memory().preferences);
    const result = await blocked.save(KEY);
    expect(result.ok).toBe(false);
  });

  it('reports a key that can’t be unlocked without exposing anything', async () => {
    const { preferences } = memory();
    const keys = new ApiKeyStore(
      {
        ...fakeCrypto(),
        decrypt: () => Promise.reject(new Error('Keychain locked')),
      },
      preferences,
    );
    await keys.save(KEY);
    const key = await keys.key();
    expect(key.ok ? null : key.error.message).toMatch(/enter it again/);
  });

  it('validates keys at the IPC boundary (trimmed; junk refused)', () => {
    expect(ApiKeySchema.parse(`  ${KEY}\n`)).toBe(KEY);
    for (const bad of [
      '',
      'sk-1234',
      'sk-ant-short',
      `${KEY} extra`,
      'sk-ant-<script>alert(1)</script>xx',
    ]) {
      expect(ApiKeySchema.safeParse(bad).success, bad).toBe(false);
    }
    expect(INVOKE_SCHEMAS['ai:saveKey'].request.safeParse({ key: KEY, other: 1 }).success).toBe(
      false,
    );
  });
});

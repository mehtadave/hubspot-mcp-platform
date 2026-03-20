import { describe, it, expect, beforeAll } from 'vitest';
import { encrypt, decrypt } from '../../security/encryption.js';
import { randomBytes } from 'crypto';

describe('Encryption', () => {
  const key = randomBytes(32);

  it('encrypts and decrypts correctly', () => {
    const plaintext = 'hubspot-refresh-token-abc123';
    const ciphertext = encrypt(plaintext, key);
    expect(ciphertext).not.toBe(plaintext);
    expect(ciphertext).toContain(':');
    const decrypted = decrypt(ciphertext, key);
    expect(decrypted).toBe(plaintext);
  });

  it('produces different ciphertext each time (unique IV)', () => {
    const a = encrypt('same-input', key);
    const b = encrypt('same-input', key);
    expect(a).not.toBe(b);
  });

  it('fails with wrong key', () => {
    const ciphertext = encrypt('secret', key);
    const wrongKey = randomBytes(32);
    expect(() => decrypt(ciphertext, wrongKey)).toThrow();
  });

  it('fails with tampered ciphertext', () => {
    const ciphertext = encrypt('secret', key);
    const tampered = ciphertext.slice(0, -4) + 'ffff';
    expect(() => decrypt(tampered, key)).toThrow();
  });
});

import { describe, it, expect } from 'vitest';
import { PIIMasker } from '../../security/pii-masker.js';

describe('PIIMasker', () => {
  const masker = new PIIMasker();

  it('masks email addresses', () => {
    expect(masker.mask('contact user@test.com now')).toBe('contact [EMAIL] now');
  });

  it('masks phone numbers', () => {
    expect(masker.mask('call 555-123-4567 today')).toBe('call [PHONE] today');
  });

  it('masks SSNs', () => {
    expect(masker.mask('ssn is 123-45-6789')).toBe('ssn is [SSN]');
  });

  it('masks credit card numbers', () => {
    expect(masker.mask('card 4111 1111 1111 1111')).toBe('card [CARD]');
  });

  it('recursively masks objects', () => {
    const obj = { email: 'user@test.com', nested: { phone: '555-123-4567' }, safe: 'hello' };
    const masked = masker.maskObject(obj) as any;
    expect(masked.email).toBe('[EMAIL]');
    expect(masked.nested.phone).toBe('[PHONE]');
    expect(masked.safe).toBe('hello');
  });

  it('handles arrays', () => {
    const arr = ['user@test.com', 'no-pii-here'];
    const masked = masker.maskObject(arr) as string[];
    expect(masked[0]).toBe('[EMAIL]');
    expect(masked[1]).toBe('no-pii-here');
  });

  it('passes through non-string primitives', () => {
    expect(masker.maskObject(42)).toBe(42);
    expect(masker.maskObject(null)).toBe(null);
    expect(masker.maskObject(true)).toBe(true);
  });
});

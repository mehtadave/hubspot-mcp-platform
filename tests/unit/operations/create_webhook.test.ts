import { describe, it, expect } from 'vitest';
import createWebhook from '../../../skills/operations/create_webhook.js';

describe('create_webhook', () => {
  it('requires approval', () => {
    expect(createWebhook.meta.requiresApproval).toBe(true);
    expect(createWebhook.meta.hub).toBe('operations');
  });

  it('validates input schema', () => {
    expect(() => createWebhook.inputSchema.parse({ targetUrl: 'https://example.com/hook', eventType: 'contact.creation' })).not.toThrow();
    expect(() => createWebhook.inputSchema.parse({ targetUrl: 'bad-url' })).toThrow();
  });
});

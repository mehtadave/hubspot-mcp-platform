import { describe, it, expect } from 'vitest';
import createContact from '../../../skills/crm/create_contact.js';
import { createMockContext } from '../../setup.js';

describe('create_contact', () => {
  it('creates a contact with valid input', async () => {
    const ctx = createMockContext();
    const result = await createContact.execute({ email: 'jane@acme.com', firstName: 'Jane', lastName: 'Doe' }, ctx);
    expect(result.success).toBe(true);
    expect(result.data?.contactId).toBe('mock-contact-123');
    expect(result.data?.email).toBe('jane@acme.com');
    expect(result.metadata.hubspotRequestCount).toBeGreaterThan(0);
  });

  it('rejects invalid email via schema', () => {
    expect(() => createContact.inputSchema.parse({ email: 'not-an-email' })).toThrow();
  });

  it('rejects unknown properties', async () => {
    const ctx = createMockContext();
    const result = await createContact.execute({ email: 'test@test.com', properties: { fake_prop: 'x' } }, ctx);
    expect(result.success).toBe(false);
    expect(result.error?.code).toBe('INVALID_PROPERTIES');
  });

  it('detects duplicate contacts', async () => {
    const ctx = createMockContext();
    (ctx.hubspotClient.crm.contacts.searchApi.doSearch as any).mockResolvedValueOnce({ total: 1, results: [{ id: 'existing-123' }], paging: null });
    const result = await createContact.execute({ email: 'dupe@test.com' }, ctx);
    expect(result.success).toBe(false);
    expect(result.error?.code).toBe('CONTACT_EXISTS');
  });

  it('logs to audit on success', async () => {
    const ctx = createMockContext();
    await createContact.execute({ email: 'audit@test.com' }, ctx);
    expect(ctx.auditLogger.log).toHaveBeenCalled();
  });

  it('has correct metadata', () => {
    expect(createContact.meta.hub).toBe('crm');
    expect(createContact.meta.requiresApproval).toBe(false);
    expect(createContact.meta.riskLevel).toBe('low');
  });
});

import { describe, it, expect } from 'vitest';
import createTicket from '../../../skills/service/create_ticket.js';
import { createMockContext } from '../../setup.js';

describe('create_ticket', () => {
  it('creates a ticket', async () => {
    const ctx = createMockContext();
    const result = await createTicket.execute({ subject: 'Bug report', priority: 'HIGH' }, ctx);
    expect(result.success).toBe(true);
    expect(result.data?.ticketId).toBe('mock-ticket-123');
  });
});

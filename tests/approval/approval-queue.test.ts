import { describe, it, expect, vi } from 'vitest';
import { ApprovalQueue } from '../../human-in-loop/approval-queue.js';

describe('ApprovalQueue', () => {
  it('submits and retrieves pending actions', async () => {
    const q = new ApprovalQueue(300);
    const id = await q.submit({ skillName: 'create_page', input: { slug: 'test' }, requestedBy: 'user-1', riskLevel: 'high', description: 'Create page' });
    expect(id).toBeTruthy();
    expect(q.getPending()).toHaveLength(1);
    expect(q.getPending()[0].status).toBe('pending');
  });

  it('approves an action', async () => {
    const q = new ApprovalQueue(300);
    const id = await q.submit({ skillName: 'create_page', input: {}, requestedBy: 'user-1', riskLevel: 'high', description: 'Test' });
    const result = await q.approve(id, 'admin-1');
    expect(result.status).toBe('approved');
    expect(result.reviewedBy).toBe('admin-1');
    expect(q.getPending()).toHaveLength(0);
  });

  it('rejects an action', async () => {
    const q = new ApprovalQueue(300);
    const id = await q.submit({ skillName: 'deploy_theme', input: {}, requestedBy: 'user-1', riskLevel: 'high', description: 'Test' });
    const result = await q.reject(id, 'admin-1', 'Not ready');
    expect(result.status).toBe('rejected');
    expect(result.justification).toBe('Not ready');
  });

  it('expires stale actions', async () => {
    const q = new ApprovalQueue(0); // 0 second timeout = instant expire
    const id = await q.submit({ skillName: 'test', input: {}, requestedBy: 'user-1', riskLevel: 'low', description: 'Test' });
    // Wait a tick for expiry
    await new Promise((r) => setTimeout(r, 10));
    expect(q.getPending()).toHaveLength(0);
    expect(q.getAction(id)?.status).toBe('expired');
  });

  it('cannot approve an already approved action', async () => {
    const q = new ApprovalQueue(300);
    const id = await q.submit({ skillName: 'test', input: {}, requestedBy: 'user-1', riskLevel: 'low', description: 'Test' });
    await q.approve(id, 'admin');
    await expect(q.approve(id, 'admin')).rejects.toThrow('already approved');
  });

  it('override requires justification of 10+ chars', async () => {
    const q = new ApprovalQueue(300);
    const id = await q.submit({ skillName: 'test', input: {}, requestedBy: 'user-1', riskLevel: 'low', description: 'Test' });
    await expect(q.override(id, 'admin', 'short')).rejects.toThrow('justification');
    const result = await q.override(id, 'admin', 'Urgent production fix required immediately');
    expect(result.status).toBe('overridden');
  });
});

import { describe, it, expect } from 'vitest';
import createEmailCampaign from '../../../skills/marketing/create_email_campaign.js';
import { createMockContext } from '../../setup.js';

describe('create_email_campaign', () => {
  it('requires approval', () => {
    expect(createEmailCampaign.meta.requiresApproval).toBe(true);
    expect(createEmailCampaign.meta.riskLevel).toBe('high');
  });

  it('creates a campaign with valid input', async () => {
    const ctx = createMockContext();
    const result = await createEmailCampaign.execute({
      name: 'Test Campaign', subject: 'Hello', senderName: 'Team', senderEmail: 'team@acme.com',
    }, ctx);
    expect(result.success).toBe(true);
    expect(result.data?.campaignId).toBeTruthy();
  });
});

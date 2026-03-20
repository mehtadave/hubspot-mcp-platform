/**
 * Example: Create a marketing email campaign and enroll contacts.
 * Both actions require human approval before execution.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

async function createCampaign(client: Client) {
  const campaign = await client.callTool({
    name: 'create_email_campaign',
    arguments: {
      name: 'Monthly Newsletter',
      subject: 'Your March Update',
      senderName: 'Acme Team',
      senderEmail: 'marketing@acme.com',
    },
  });
  console.log('Campaign:', JSON.stringify(campaign, null, 2));

  const enrollment = await client.callTool({
    name: 'enroll_in_workflow',
    arguments: { workflowId: 'wf-456', contactEmail: 'subscriber@example.com' },
  });
  console.log('Enrollment:', JSON.stringify(enrollment, null, 2));
}

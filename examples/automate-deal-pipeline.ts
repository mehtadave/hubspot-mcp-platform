/**
 * Example: Create and automate a deal pipeline.
 * Pipeline creation requires approval; stage moves and forecasts do not.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

async function automatePipeline(client: Client) {
  const pipeline = await client.callTool({
    name: 'create_pipeline',
    arguments: {
      label: 'Enterprise Sales',
      stages: [
        { label: 'Discovery', displayOrder: 0, probability: 0.1 },
        { label: 'Proposal', displayOrder: 1, probability: 0.4 },
        { label: 'Negotiation', displayOrder: 2, probability: 0.7 },
        { label: 'Closed Won', displayOrder: 3, probability: 1.0 },
      ],
    },
  });
  console.log('Pipeline:', JSON.stringify(pipeline, null, 2));

  const deal = await client.callTool({
    name: 'create_deal',
    arguments: {
      dealName: 'Acme Corp Enterprise',
      pipeline: 'pipeline-id',
      stage: 'discovery-stage-id',
      amount: 150000,
      closeDate: '2026-06-30',
    },
  });
  console.log('Deal:', JSON.stringify(deal, null, 2));

  await client.callTool({
    name: 'move_deal_stage',
    arguments: { dealId: 'deal-123', stageId: 'proposal-stage-id' },
  });

  const forecast = await client.callTool({
    name: 'get_forecast',
    arguments: { pipelineId: 'pipeline-id', period: 'this_quarter' },
  });
  console.log('Forecast:', JSON.stringify(forecast, null, 2));
}

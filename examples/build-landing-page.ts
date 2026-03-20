/**
 * Example: Build a landing page in HubSpot CMS via MCP tools.
 * create_page is high-risk and requires human approval.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

async function buildLandingPage(client: Client) {
  const result = await client.callTool({
    name: 'create_page',
    arguments: {
      name: 'Q4 Product Launch',
      slug: 'q4-product-launch',
      htmlContent: '<h1>Introducing Our New Product</h1><p>Available now.</p>',
      metaTitle: 'Q4 Product Launch | Acme Corp',
      metaDescription: 'Discover our latest innovation.',
    },
  });
  console.log('Result:', JSON.stringify(result, null, 2));
}

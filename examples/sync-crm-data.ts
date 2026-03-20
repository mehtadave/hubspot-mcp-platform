/**
 * Example: Sync CRM data — search, upsert, and associate objects.
 * Read/write operations that don't require approval.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

async function syncCrmData(client: Client) {
  const existing = await client.callTool({
    name: 'search_contacts',
    arguments: { query: 'acme.com', properties: ['email', 'firstname', 'lastname'], limit: 50 },
  });
  console.log('Existing:', JSON.stringify(existing, null, 2));

  const sync = await client.callTool({
    name: 'sync_data',
    arguments: {
      objectType: 'contacts',
      records: [
        { idProperty: 'email', idValue: 'new@acme.com', properties: { firstname: 'New', lastname: 'Contact' } },
      ],
    },
  });
  console.log('Sync:', JSON.stringify(sync, null, 2));

  await client.callTool({
    name: 'associate_objects',
    arguments: { fromObjectType: 'contacts', fromObjectId: 'c-123', toObjectType: 'companies', toObjectId: 'co-456' },
  });
}

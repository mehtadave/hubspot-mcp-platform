/**
 * Example: Deploy a chatbot in HubSpot Service Hub.
 * create_chatflow requires human approval.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

async function deployChatbot(client: Client) {
  const result = await client.callTool({
    name: 'create_chatflow',
    arguments: {
      name: 'Support Bot',
      type: 'bot',
      welcomeMessage: 'Hi! How can I help you today?',
      targetPages: ['/support', '/help'],
    },
  });
  console.log('Chatbot:', JSON.stringify(result, null, 2));
}

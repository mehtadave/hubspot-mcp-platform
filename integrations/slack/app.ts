import { App, LogLevel } from '@slack/bolt';
import type { SlackDependencies } from './types.js';
import { SlackAuthMiddleware } from './auth-middleware.js';
import { registerCommands } from './commands.js';
import { registerMessageHandler } from './messages.js';
import { registerApprovalHandler } from './approval-handler.js';

export async function startSlackApp(deps: SlackDependencies): Promise<void> {
  const botToken = process.env.SLACK_BOT_TOKEN;
  const signingSecret = process.env.SLACK_SIGNING_SECRET;

  if (!botToken || !signingSecret) {
    throw new Error('SLACK_BOT_TOKEN and SLACK_SIGNING_SECRET are required when SLACK_ENABLED=true');
  }

  const app = new App({
    token: botToken,
    signingSecret,
    appToken: process.env.SLACK_APP_TOKEN,
    socketMode: process.env.SLACK_SOCKET_MODE === 'true',
    logLevel: LogLevel.INFO,
  });

  const authMiddleware = new SlackAuthMiddleware();

  registerCommands(app, deps, authMiddleware);
  registerMessageHandler(app, deps, authMiddleware);
  registerApprovalHandler(app, deps);

  await app.start();
  console.log('⚡ Slack bot is running');
}

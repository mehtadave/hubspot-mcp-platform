import * as readline from 'readline';
import { ApprovalQueue } from './approval-queue.js';
import type { AuditLogger } from '../audit/logger.js';

export class CLIApprover {
  private rl: readline.Interface | null = null;

  constructor(private queue: ApprovalQueue, private auditLogger: AuditLogger) {}

  async start(): Promise<void> {
    this.rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    console.log('\n=== HubSpot MCP Approval Console ===');
    console.log('Polling for pending actions...\n');
    this.poll();
  }

  stop(): void {
    this.rl?.close();
    this.rl = null;
  }

  private async poll(): Promise<void> {
    if (!this.rl) return;

    const pending = this.queue.getPending();

    if (pending.length === 0) {
      setTimeout(() => this.poll(), 5000);
      return;
    }

    for (const action of pending) {
      if (!this.rl) return;

      console.log(`\n--- Pending Action: ${action.id} ---`);
      console.log(`  Skill:       ${action.skillName}`);
      console.log(`  Risk:        ${action.riskLevel}`);
      console.log(`  Description: ${action.description}`);
      console.log(`  Requested:   ${action.requestedBy}`);
      console.log(`  Expires:     ${action.expiresAt.toISOString()}`);
      console.log(`  Input:       ${JSON.stringify(action.input, null, 2)}`);

      const answer = await this.prompt('  [A]pprove / [R]eject / [S]kip? ');
      const choice = answer.trim().toLowerCase();

      if (choice === 'a') {
        await this.queue.approve(action.id, 'cli-admin');
        await this.auditLogger.log({ user: 'cli-admin', action: 'cli_approval', target: `action:${action.id}`, input: { skillName: action.skillName }, result: 'approved' });
        console.log('  ✓ Approved');
      } else if (choice === 'r') {
        const reason = await this.prompt('  Reason: ');
        await this.queue.reject(action.id, 'cli-admin', reason);
        await this.auditLogger.log({ user: 'cli-admin', action: 'cli_rejection', target: `action:${action.id}`, input: { skillName: action.skillName, reason }, result: 'rejected' });
        console.log('  ✗ Rejected');
      } else {
        console.log('  ⏭ Skipped');
      }
    }

    setTimeout(() => this.poll(), 5000);
  }

  private prompt(question: string): Promise<string> {
    return new Promise((resolve) => {
      this.rl!.question(question, resolve);
    });
  }
}

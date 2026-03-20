import { createHash, randomUUID } from 'crypto';
import { appendFileSync, mkdirSync } from 'fs';
import { dirname } from 'path';
import { PIIMasker } from '../security/pii-masker.js';
import type { AuditEntry } from './types.js';

export class AuditLogger {
  private previousHash: string = '0';
  private buffer: string[] = [];
  private piiMasker = new PIIMasker();

  constructor(
    private logPath: string = './logs/audit.jsonl',
    private hashChain: boolean = true
  ) {
    mkdirSync(dirname(this.logPath), { recursive: true });
  }

  async log(entry: Omit<AuditEntry, 'id' | 'timestamp' | 'hash' | 'previousHash'>): Promise<void> {
    const maskedInput = this.piiMasker.maskObject(entry.input);
    const maskedError = entry.error ? this.piiMasker.mask(entry.error) : undefined;

    const full: AuditEntry = {
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      user: entry.user,
      action: entry.action,
      target: entry.target,
      input: maskedInput,
      result: entry.result,
      error: maskedError,
    };

    if (this.hashChain) {
      full.previousHash = this.previousHash;
      full.hash = this.computeHash(full);
      this.previousHash = full.hash;
    }

    const line = JSON.stringify(full);
    this.buffer.push(line);

    // Write immediately for safety (append-only)
    try {
      appendFileSync(this.logPath, line + '\n', 'utf8');
    } catch (err) {
      console.error('[audit] Failed to write log:', err);
    }
  }

  async flush(): Promise<void> {
    this.buffer = [];
  }

  private computeHash(entry: AuditEntry): string {
    const payload = `${entry.id}|${entry.timestamp}|${entry.user}|${entry.action}|${entry.target}|${entry.result}|${entry.previousHash}`;
    return createHash('sha256').update(payload).digest('hex');
  }
}

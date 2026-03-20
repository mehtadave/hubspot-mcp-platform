import { randomUUID } from 'crypto';

export interface PendingAction {
  id: string;
  skillName: string;
  input: unknown;
  requestedBy: string;
  requestedAt: Date;
  expiresAt: Date;
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'overridden';
  reviewedBy?: string;
  reviewedAt?: Date;
  justification?: string;
  riskLevel: 'low' | 'medium' | 'high';
  description: string;
}

export class ApprovalQueue {
  private queue: Map<string, PendingAction> = new Map();

  constructor(private timeoutSeconds: number = 300) {}

  async submit(action: Omit<PendingAction, 'id' | 'status' | 'requestedAt' | 'expiresAt'>): Promise<string> {
    const id = randomUUID();
    const pending: PendingAction = {
      ...action,
      id,
      status: 'pending',
      requestedAt: new Date(),
      expiresAt: new Date(Date.now() + this.timeoutSeconds * 1000),
    };
    this.queue.set(id, pending);
    return id;
  }

  async approve(id: string, reviewedBy: string): Promise<PendingAction> {
    const action = this.getAndValidate(id);
    action.status = 'approved';
    action.reviewedBy = reviewedBy;
    action.reviewedAt = new Date();
    return action;
  }

  async reject(id: string, reviewedBy: string, reason?: string): Promise<PendingAction> {
    const action = this.getAndValidate(id);
    action.status = 'rejected';
    action.reviewedBy = reviewedBy;
    action.reviewedAt = new Date();
    action.justification = reason;
    return action;
  }

  async override(id: string, reviewedBy: string, justification: string): Promise<PendingAction> {
    if (!justification || justification.trim().length < 10) {
      throw new Error('Override justification must be at least 10 characters.');
    }
    const action = this.getAndValidate(id);
    action.status = 'overridden';
    action.reviewedBy = reviewedBy;
    action.reviewedAt = new Date();
    action.justification = justification;
    return action;
  }

  getAction(id: string): PendingAction | undefined {
    this.expireStale();
    return this.queue.get(id);
  }

  getPending(): PendingAction[] {
    this.expireStale();
    return Array.from(this.queue.values()).filter((a) => a.status === 'pending');
  }

  getAll(): PendingAction[] {
    this.expireStale();
    return Array.from(this.queue.values());
  }

  private getAndValidate(id: string): PendingAction {
    this.expireStale();
    const action = this.queue.get(id);
    if (!action) throw new Error(`Action ${id} not found.`);
    if (action.status !== 'pending') throw new Error(`Action ${id} is already ${action.status}.`);
    return action;
  }

  private expireStale(): void {
    const now = new Date();
    for (const action of this.queue.values()) {
      if (action.status === 'pending' && now > action.expiresAt) {
        action.status = 'expired';
      }
    }
  }
}

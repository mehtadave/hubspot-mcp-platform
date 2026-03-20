import { z } from 'zod';

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolResult {
  content: Array<{ type: 'text'; text: string }>;
  isError: boolean;
}

export interface PendingApprovalResult {
  pendingApproval: true;
  actionId: string;
  skillName: string;
  description: string;
  riskLevel: string;
  expiresAt: number;
  maskedInput: unknown;
}

export interface ExecutionContext {
  user: string;
  role: 'viewer' | 'operator' | 'admin';
}

export interface ServerDependencies {
  config: import('../configs/default.js').AppConfig;
}

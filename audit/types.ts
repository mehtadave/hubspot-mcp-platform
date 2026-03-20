export interface AuditEntry {
  id: string;
  timestamp: string;
  user: string;
  action: string;
  target: string;
  input: unknown;
  result: 'success' | 'error' | 'pending' | 'approved' | 'rejected' | 'override_granted' | 'partial';
  error?: string;
  hash?: string;
  previousHash?: string;
}

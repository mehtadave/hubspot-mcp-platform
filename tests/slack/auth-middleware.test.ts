import { describe, it, expect, beforeEach, vi } from 'vitest';

// Set env before importing
vi.stubEnv('SLACK_ROLE_MAP', 'U111:admin,U222:operator,U333:viewer');
vi.stubEnv('RBAC_DEFAULT_ROLE', 'viewer');

import { SlackAuthMiddleware } from '../../integrations/slack/auth-middleware.js';
import { Role } from '../../security/rbac.js';

describe('SlackAuthMiddleware', () => {
  const auth = new SlackAuthMiddleware();

  it('maps known user IDs to roles', () => {
    expect(auth.resolveRole('U111')).toBe(Role.ADMIN);
    expect(auth.resolveRole('U222')).toBe(Role.OPERATOR);
    expect(auth.resolveRole('U333')).toBe(Role.VIEWER);
  });

  it('falls back to default role for unknown users', () => {
    expect(auth.resolveRole('U999')).toBe(Role.VIEWER);
  });

  it('identifies admins correctly', () => {
    expect(auth.isAdmin('U111')).toBe(true);
    expect(auth.isAdmin('U222')).toBe(false);
  });
});

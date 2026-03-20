import { Role } from '../../security/rbac.js';

export class SlackAuthMiddleware {
  private roleMap: Map<string, Role>;

  constructor() {
    this.roleMap = new Map();
    const mapping = process.env.SLACK_ROLE_MAP || '';
    for (const pair of mapping.split(',').filter(Boolean)) {
      const [userId, role] = pair.split(':').map((s) => s.trim());
      if (userId && role && Object.values(Role).includes(role as Role)) {
        this.roleMap.set(userId, role as Role);
      }
    }
  }

  resolveRole(slackUserId: string): Role {
    return this.roleMap.get(slackUserId) || (process.env.RBAC_DEFAULT_ROLE as Role) || Role.VIEWER;
  }

  isAdmin(slackUserId: string): boolean {
    return this.resolveRole(slackUserId) === Role.ADMIN;
  }
}

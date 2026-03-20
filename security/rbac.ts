import type { SkillMetadata } from '../skills/base-skill.js';

export enum Role {
  VIEWER = 'viewer',
  OPERATOR = 'operator',
  ADMIN = 'admin',
}

export enum Permission {
  READ_CONTACTS = 'read:contacts',
  READ_COMPANIES = 'read:companies',
  READ_DEALS = 'read:deals',
  READ_TICKETS = 'read:tickets',
  READ_CONTENT = 'read:content',
  READ_ANALYTICS = 'read:analytics',
  WRITE_CONTACTS = 'write:contacts',
  WRITE_COMPANIES = 'write:companies',
  WRITE_DEALS = 'write:deals',
  WRITE_TICKETS = 'write:tickets',
  WRITE_CONTENT = 'write:content',
  DELETE_OBJECTS = 'delete:objects',
  SEND_EMAILS = 'send:emails',
  PUBLISH_CONTENT = 'publish:content',
  MODIFY_WORKFLOWS = 'modify:workflows',
  MANAGE_WEBHOOKS = 'manage:webhooks',
}

const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  [Role.VIEWER]: [
    Permission.READ_CONTACTS, Permission.READ_COMPANIES, Permission.READ_DEALS,
    Permission.READ_TICKETS, Permission.READ_CONTENT, Permission.READ_ANALYTICS,
  ],
  [Role.OPERATOR]: [
    // All viewer permissions
    Permission.READ_CONTACTS, Permission.READ_COMPANIES, Permission.READ_DEALS,
    Permission.READ_TICKETS, Permission.READ_CONTENT, Permission.READ_ANALYTICS,
    // Plus write permissions
    Permission.WRITE_CONTACTS, Permission.WRITE_COMPANIES, Permission.WRITE_DEALS,
    Permission.WRITE_TICKETS, Permission.WRITE_CONTENT,
  ],
  [Role.ADMIN]: Object.values(Permission), // Everything
};

export class RBACManager {
  checkPermission(userRole: Role, requiredPermissions: Permission[]): boolean {
    const userPerms = ROLE_PERMISSIONS[userRole];
    return requiredPermissions.every((p) => userPerms.includes(p));
  }

  getRequiredPermissions(skill: SkillMetadata): Permission[] {
    const perms: Permission[] = [];

    // Map hub + risk to permissions
    const readPerm = this.hubToReadPermission(skill.hub);
    if (readPerm) perms.push(readPerm);

    if (skill.riskLevel !== 'low' || skill.meta?.name?.startsWith('create') || skill.meta?.name?.startsWith('update')) {
      const writePerm = this.hubToWritePermission(skill.hub);
      if (writePerm) perms.push(writePerm);
    }

    if (skill.destructive) perms.push(Permission.DELETE_OBJECTS);
    if (skill.requiredScopes.some((s) => s.includes('email') || s.includes('send'))) perms.push(Permission.SEND_EMAILS);
    if (skill.hub === 'cms' && skill.riskLevel === 'high') perms.push(Permission.PUBLISH_CONTENT);
    if (skill.name.includes('workflow') || skill.name.includes('automation')) perms.push(Permission.MODIFY_WORKFLOWS);
    if (skill.name.includes('webhook')) perms.push(Permission.MANAGE_WEBHOOKS);

    return [...new Set(perms)];
  }

  private hubToReadPermission(hub: string): Permission | null {
    const map: Record<string, Permission> = {
      crm: Permission.READ_CONTACTS, marketing: Permission.READ_ANALYTICS,
      sales: Permission.READ_DEALS, service: Permission.READ_TICKETS,
      cms: Permission.READ_CONTENT, operations: Permission.READ_ANALYTICS,
    };
    return map[hub] || null;
  }

  private hubToWritePermission(hub: string): Permission | null {
    const map: Record<string, Permission> = {
      crm: Permission.WRITE_CONTACTS, marketing: Permission.WRITE_CONTENT,
      sales: Permission.WRITE_DEALS, service: Permission.WRITE_TICKETS,
      cms: Permission.WRITE_CONTENT, operations: Permission.WRITE_CONTENT,
    };
    return map[hub] || null;
  }
}

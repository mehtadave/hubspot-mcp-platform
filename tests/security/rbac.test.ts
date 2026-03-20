import { describe, it, expect } from 'vitest';
import { RBACManager, Role, Permission } from '../../security/rbac.js';

describe('RBACManager', () => {
  const rbac = new RBACManager();

  it('viewer can read but not write', () => {
    expect(rbac.checkPermission(Role.VIEWER, [Permission.READ_CONTACTS])).toBe(true);
    expect(rbac.checkPermission(Role.VIEWER, [Permission.WRITE_CONTACTS])).toBe(false);
  });

  it('operator can read and write but not delete', () => {
    expect(rbac.checkPermission(Role.OPERATOR, [Permission.READ_CONTACTS])).toBe(true);
    expect(rbac.checkPermission(Role.OPERATOR, [Permission.WRITE_CONTACTS])).toBe(true);
    expect(rbac.checkPermission(Role.OPERATOR, [Permission.DELETE_OBJECTS])).toBe(false);
  });

  it('admin can do everything', () => {
    for (const perm of Object.values(Permission)) {
      expect(rbac.checkPermission(Role.ADMIN, [perm])).toBe(true);
    }
  });

  it('checks multiple permissions at once', () => {
    expect(rbac.checkPermission(Role.OPERATOR, [Permission.READ_CONTACTS, Permission.WRITE_CONTACTS])).toBe(true);
    expect(rbac.checkPermission(Role.OPERATOR, [Permission.WRITE_CONTACTS, Permission.DELETE_OBJECTS])).toBe(false);
  });
});

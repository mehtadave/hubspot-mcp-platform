import { describe, it, expect } from 'vitest';
import associateObjects from '../../../skills/crm/associate_objects.js';
import { createMockContext } from '../../setup.js';

describe('associate_objects', () => {
  it('creates an association between two objects', async () => {
    const ctx = createMockContext();
    const result = await associateObjects.execute({
      fromObjectType: 'contacts', fromObjectId: 'c-1',
      toObjectType: 'companies', toObjectId: 'co-1',
    }, ctx);
    expect(result.success).toBe(true);
    expect(result.data?.created).toBe(true);
  });

  it('rejects invalid association types', async () => {
    const ctx = createMockContext();
    (ctx.hubspotClient.crm.associations.v4.schema.definitionsApi.getAll as any).mockResolvedValueOnce({ results: [] });
    const result = await associateObjects.execute({
      fromObjectType: 'contacts', fromObjectId: 'c-1',
      toObjectType: 'companies', toObjectId: 'co-1',
    }, ctx);
    expect(result.success).toBe(false);
  });
});

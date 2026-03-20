import { describe, it, expect } from 'vitest';
import moveDealStage from '../../../skills/sales/move_deal_stage.js';
import { createMockContext } from '../../setup.js';

describe('move_deal_stage', () => {
  it('moves a deal to a new stage', async () => {
    const ctx = createMockContext();
    const result = await moveDealStage.execute({ dealId: 'd-1', stageId: 'stage-2' }, ctx);
    expect(result.success).toBe(true);
    expect(result.data?.newStage).toBe('stage-2');
  });

  it('does not require approval', () => {
    expect(moveDealStage.meta.requiresApproval).toBe(false);
  });
});

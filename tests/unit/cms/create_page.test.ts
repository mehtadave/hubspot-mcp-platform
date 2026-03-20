import { describe, it, expect } from 'vitest';
import createPage from '../../../skills/cms/create_page.js';

describe('create_page', () => {
  it('requires approval (high risk CMS operation)', () => {
    expect(createPage.meta.requiresApproval).toBe(true);
    expect(createPage.meta.riskLevel).toBe('high');
    expect(createPage.meta.hub).toBe('cms');
  });

  it('validates input schema', () => {
    expect(() => createPage.inputSchema.parse({})).toThrow();
    expect(() => createPage.inputSchema.parse({ name: 'About', slug: 'about' })).not.toThrow();
  });
});

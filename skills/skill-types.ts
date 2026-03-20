import { z } from 'zod';

/** Reusable schema for HubSpot custom properties (key-value string pairs). */
export const PropertiesSchema = z
  .record(z.string(), z.string())
  .optional()
  .describe('Additional HubSpot properties as key-value pairs');

/** Reusable pagination params. */
export const PaginationSchema = z.object({
  limit: z.number().int().min(1).max(100).default(20).describe('Max results to return'),
  after: z.string().optional().describe('Cursor for next page'),
});

/** Standard portal URL builder. */
export function portalUrl(objectType: string, objectId: string): string {
  const portalId = process.env.HUBSPOT_PORTAL_ID || 'unknown';
  return `https://app.hubspot.com/contacts/${portalId}/${objectType}/${objectId}`;
}

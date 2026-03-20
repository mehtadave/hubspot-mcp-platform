# Skills Reference

Every skill follows the same pattern: validated input → HubSpot API call → structured output.

## Common Response Format

All skills return:

```json
{
  "success": true,
  "data": { ... },
  "metadata": {
    "executionTimeMs": 142,
    "hubspotRequestCount": 2
  }
}
```

On error:

```json
{
  "success": false,
  "error": {
    "code": "INVALID_PROPERTIES",
    "message": "Unknown contact properties: fake_prop",
    "retryable": false
  },
  "metadata": { "executionTimeMs": 45, "hubspotRequestCount": 1 }
}
```

## CRM Skills

### create_contact
Create a new contact. Validates email uniqueness and property names.

**Input**: `email` (required), `firstName`, `lastName`, `phone`, `company`, `properties`
**Output**: `contactId`, `email`, `createdAt`, `portalUrl`

### update_contact
Update properties on an existing contact.

**Input**: `contactId` (required), `properties` (required, key-value pairs)
**Output**: `contactId`, `updatedAt`, `portalUrl`

### search_contacts
Search contacts by query string.

**Input**: `query` (required), `properties` (array), `limit`, `after`
**Output**: `total`, `results[]`, `nextCursor`

### create_company / create_deal / associate_objects
See input schemas in source files for full parameter details.

## Marketing Skills

### create_email_campaign ⚠️ Requires Approval
**Input**: `name`, `subject`, `senderName`, `senderEmail`, `contentHtml`, `listIds`

### enroll_in_workflow ⚠️ Requires Approval
**Input**: `workflowId`, `contactEmail`

### create_form / get_campaign_analytics
Read-only or low-risk operations that do not require approval.

## Sales Skills

### create_pipeline ⚠️ Requires Approval
**Input**: `label`, `stages[]` (with label, displayOrder, probability), `objectType`

### move_deal_stage / get_forecast / create_sequence
See source files for input schemas.

## Service / CMS / Operations Skills

Full input/output schemas are defined as Zod schemas in each skill file and are auto-documented via the MCP `listTools` endpoint, which returns JSON Schema for every skill.

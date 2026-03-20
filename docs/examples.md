# Working Examples

## 1. Build a Landing Page

```typescript
// Step 1: Create the page (requires approval)
await callTool('create_page', {
  name: 'Q4 Product Launch',
  slug: 'q4-product-launch',
  templatePath: 'custom/landing-page.html',
  htmlContent: '<h1>Introducing Our New Product</h1><p>Available now.</p>',
  metaTitle: 'Q4 Product Launch | Acme Corp',
  metaDescription: 'Discover our latest innovation.',
});
// → Enters approval queue. Admin approves via Slack or CLI.
// → Returns: { pageId: "123", url: "/q4-product-launch", status: "DRAFT" }
```

## 2. Create a Marketing Campaign

```typescript
// Step 1: Create the email campaign (requires approval)
await callTool('create_email_campaign', {
  name: 'Monthly Newsletter - March',
  subject: 'Your March Update from Acme',
  senderName: 'Acme Team',
  senderEmail: 'marketing@acme.com',
  contentHtml: '<h1>March Highlights</h1>...',
});

// Step 2: Enroll contacts in a follow-up workflow (requires approval)
await callTool('enroll_in_workflow', {
  workflowId: 'wf-456',
  contactEmail: 'subscriber@example.com',
});
```

## 3. Sync CRM Data

```typescript
// Step 1: Search for existing contacts
const existing = await callTool('search_contacts', {
  query: 'acme.com',
  properties: ['email', 'firstname', 'lastname'],
  limit: 50,
});

// Step 2: Batch upsert new records
await callTool('sync_data', {
  objectType: 'contacts',
  records: [
    { idProperty: 'email', idValue: 'new@acme.com', properties: { firstname: 'New', lastname: 'Contact' } },
    { idProperty: 'email', idValue: 'existing@acme.com', properties: { lastname: 'Updated' } },
  ],
});
// → Returns: { created: 1, updated: 1, errors: 0 }

// Step 3: Associate contacts with their company
await callTool('associate_objects', {
  fromObjectType: 'contacts', fromObjectId: 'c-123',
  toObjectType: 'companies', toObjectId: 'co-456',
});
```

## 4. Deploy a Chatbot

```typescript
// Step 1: Create the chatflow (requires approval)
await callTool('create_chatflow', {
  name: 'Support Bot',
  type: 'bot',
  welcomeMessage: 'Hi! How can I help you today?',
  targetPages: ['/support', '/help'],
});
// → Enters approval queue. Admin approves.
// → Returns: { chatflowId: "cf-789", name: "Support Bot", type: "bot" }
```

## 5. Automate a Deal Pipeline

```typescript
// Step 1: Create a custom pipeline (requires approval)
await callTool('create_pipeline', {
  label: 'Enterprise Sales',
  stages: [
    { label: 'Discovery', displayOrder: 0, probability: 0.1 },
    { label: 'Proposal', displayOrder: 1, probability: 0.4 },
    { label: 'Negotiation', displayOrder: 2, probability: 0.7 },
    { label: 'Closed Won', displayOrder: 3, probability: 1.0 },
  ],
});

// Step 2: Create a deal in the pipeline
await callTool('create_deal', {
  dealName: 'Acme Corp Enterprise',
  pipeline: 'pipeline-id',
  stage: 'discovery-stage-id',
  amount: 150000,
  closeDate: '2026-06-30',
});

// Step 3: Move deal through stages as it progresses
await callTool('move_deal_stage', {
  dealId: 'deal-123',
  stageId: 'proposal-stage-id',
});

// Step 4: Check forecast
const forecast = await callTool('get_forecast', {
  pipelineId: 'pipeline-id',
  period: 'this_quarter',
});
// → Returns: { totalDeals: 12, totalValue: 450000, weightedValue: 185000, stageBreakdown: [...] }
```

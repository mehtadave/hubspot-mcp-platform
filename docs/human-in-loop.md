# Human-in-the-Loop Controls

## Philosophy

Any action that is destructive, irreversible, or could impact external recipients requires explicit human approval before execution. The AI agent cannot bypass this.

## What Requires Approval

- All CMS publishing (pages, blogs, themes)
- Email campaigns and workflow enrollments
- Pipeline and sequence creation
- Chatflow creation
- Webhook subscriptions
- Automation rule creation

## Approval Interfaces

### CLI (`npm run approve`)

Interactive terminal that polls for pending actions every 5 seconds. For each action, displays the skill name, risk level, description, requester, expiry time, and (PII-masked) input. Options: Approve, Reject, Skip.

### Slack

When `SLACK_ENABLED=true` and `SLACK_APPROVAL_CHANNEL` is set, pending actions appear as interactive messages with Approve/Reject buttons. Any user mapped to the `admin` role can approve.

## Timeout and Expiry

Unapproved actions expire after `HITL_TIMEOUT_SECONDS` (default: 300s / 5 minutes). Expired actions cannot be approved retroactively — the agent must re-submit.

## Override

Overrides bypass the approval queue but require:
1. An explicit request from the end user (never initiated by the AI agent)
2. A written justification (minimum 10 characters)
3. Full audit trail logging with severity `warning`

## Policy Engine

Approval policies are configurable in `human-in-loop/policies.ts`. Default policies check: destructive flag, risk level, CMS publishing, workflow modifications, and email sending.

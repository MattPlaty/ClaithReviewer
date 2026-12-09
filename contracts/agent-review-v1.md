# Cliath agent review request and result

Draft for the first synthetic work-order closure review (O03). The application and worker can use the sample payloads to build and test their sides of the integration locally. The [JSON Schema](agent-review-v1.schema.json) defines message shapes. The [handoff plan](../knowledge/plans/agent-and-template-handoff.md#pilot-integration-plan) tracks implementation and verification.

## 1. Consultant asks Cliath to review selected evidence

`POST /api/projects/{projectId}/tasks` uses the existing [consultant API](../API.md). The browser generates a UUID for the `Idempotency-Key` header and reuses it when retrying the same request. The application checks the consultant's access and project state, uses the assigned agent and saves the task with its selected evidence version IDs and usage reservation in the same transaction.

```json
{
  "taskType": "evidence_review",
  "evidenceVersionIds": ["313e1419-a9dc-4d48-a280-1499705ab52b"]
}
```

With intake configured, a new request returns HTTP `202` and the saved task in `pending_dispatch`. An identical repeat returns HTTP `200` and the same task. The project UI can use the existing task list to show progress. A project-scoped draft read route and review UI still need to be built.

## 2. Cliath gives the private worker a task ID

Proposed worker route `POST /internal/tasks/v1`. The dispatcher sends the stored task ID via Cloud Tasks with a service-account OIDC token for the private Cloud Run worker. The [dispatch request schema](agent-review-v1.schema.json#/$defs/dispatchRequest) permits this field only.

```json
{
  "taskId": "8c668510-7f49-4f36-b20f-1c343aa81541"
}
```

- The task ID locates the record. Cloud Run invocation IAM authenticates the queue identity, and application code still checks the task and project authority.
- A narrow trusted lookup and claim must resolve the recorded consultant, project, agent, pinned release and selected evidence. The restricted PostgreSQL worker role needs its project context before it can read private rows. Design the claim and bootstrap of that context together, and keep the lookup inside trusted application code or a tightly scoped database routine.
- The executor runs with fresh context for that task. It can read the approved framework and knowledge release, selected evidence and eligible memory from that project through server-bound tools. O03 comes from the synthetic exercise configuration. Tool inputs leave ownership and release selection with the server.
- Keep the database task as the durable record. Dispatch retries must preserve the same task ID and never replace a newer worker state. The worker needs a claim and expiry for recovery. Recheck permission and evidence eligibility before reads and before saving a result.
- Send a successful HTTP response to acknowledge delivery after durable completion or a recorded terminal decision. Make incomplete transient work retryable. If a completed task is delivered again, acknowledge the existing result. Save the draft and settle usage through task-keyed writes so a retry produces one visible draft. [Cloud Tasks delivery behaviour](https://docs.cloud.google.com/tasks/docs/common-pitfalls)

## 3. The agent proposes a review draft

Use the [review draft schema](agent-review-v1.schema.json#/$defs/reviewDraft) at the boundary of the colleague's agent adapter. The response travels from the adapter to the trusted worker. The queue acknowledgement can be empty.

```json
{
  "schemaVersion": 1,
  "requirementId": "O03",
  "assessedScope": "Synthetic example work order WO-001",
  "assessmentPeriod": null,
  "finding": {
    "applicability": "applicable",
    "localOutcome": "unknown",
    "proposedIntegratedOutcome": "unknown",
    "requiredOutcomeUnmet": false,
    "materialUnknown": true,
    "unresolvedContradiction": false,
    "conditions": []
  },
  "rationale": "The work order records closure but includes no check that the fault was resolved.",
  "citations": [
    {
      "evidenceVersionId": "313e1419-a9dc-4d48-a280-1499705ab52b",
      "sourceAnchor": "page:1"
    }
  ],
  "missingOrConflictingEvidence": ["A post-work inspection or test confirming the outcome."],
  "nextStep": "Request the outcome check for WO-001."
}
```

Trusted code checks each cited evidence version and anchor against the eligible material supplied to the run. It verifies condition identifiers against the pinned requirement and supplies the condition kind from the framework. The app supplies the independently recorded human-exclusion decision and applies its [existing finding rules](../src/domain/finding-rules.ts). The app adds the task, agent, release and execution metadata when saving. The consultant assesses whether the evidence supports the draft and approves the result.

## First joint test

Matthew's side supplies the authorised task, a fixture evidence version, scoped retrieval, private queue and worker identity, and task status and draft storage. The colleague supplies the O03 template, fake-model adapter, example draft and expected citations. Both verify that the same queued task delivered twice leaves one visible draft. Also exercise an unselected item from the same project, a second project for the same consultant, and a project owned by a different consultant. Each must be unavailable to the original run.

# Project assessment agent contract

This contract connects the full baseline, targeted and discovery workflows to the existing assigned project agent. It extends the [first O03 exercise](agent-review-v1.md). The same project can run these modes against different approved sets of evidence.

## Request a review

The signed-in consultant sends `POST /api/projects/{projectId}/assessments` and an `Idempotency-Key` UUID. Reuse that UUID for a retry of the same request.

```json
{
  "assessment": {
    "mode": "targeted",
    "title": "Asset handover procedure",
    "scope": "Building A maintenance handover",
    "audience": "internal",
    "standards": ["Cliath Guide"],
    "profile": "procedure-plan",
    "purpose": "Check how the procedure records asset information acceptance."
  },
  "evidenceVersionIds": ["313e1419-a9dc-4d48-a280-1499705ab52b"]
}
```

- **Baseline** uses the provisional Cliath Guide with the case scope and selected evidence. Set `standards` to `["Cliath Guide"]`. Document profile and purpose are specific to the two document modes.
- **Targeted** requires `["Cliath Guide"]`, a document profile and a purpose.
- **Discovery** requires a document profile and purpose, with an empty `standards` array. The application labels its findings as candidate uses for later scoped review.

The response is `202` for a new task and `200` for an identical replay. A changed request under an existing key returns `409`. A selected version must be current and ready in the signed-in consultant's project. The initial limit is 25 files per request. The reservation and task are committed together. The project-only list shows queued and completed work.

## Invoke the assigned agent

Call `runProjectAssessment(database, taskId, executeAgent)` from the private dispatch runtime. Dispatch sends the task ID. The worker resolves account, project, project agent and pinned template from the stored assignment. The model receives only the `AssessmentAgentPacket`, including the review brief, selected excerpts and exact source identities, template instructions and release IDs, published requirements and linked conditions, permitted budget and review guidance. Keep every provider invocation idempotent on this stable `taskId`, including recovery after a network or worker failure. Observe the provided abort signal.

The production worker sends the packet to the adapter's `POST /internal/assessments/v2` with an audience-bound Google ID token and `Idempotency-Key: <taskId>`. Return JSON `{ taskId, draft, usage }` under HTTP `200`. The `taskId` must match the original request. A replay after the provider finished must return the stored result and receipt for the same key. The worker source does not deploy the colleague's adapter. See the [private service configuration](../tools/assessment-service/README.md) for the two Cliath roles.

Supply usage from the provider receipt as decimal strings for `tokens` and `costGbp`. The model response supplies the `draft` data only. Stop at the reserved budget when invoking the provider. If the receipt exceeds it, Cliath records that usage and rejects the draft. In-process tests can omit usage for a simulated invocation. Prior project history outside the selected file set is excluded from the initial packet.

When the receipt refers to one identifiable model, the adapter can also send its public `modelId` and measured token counts as decimal strings. The model identifier must be a canonical provider or deployment catalogue identifier of up to 80 ASCII characters. Use only letters, numbers, periods, underscores, colons, slashes and hyphens. Omit it when the tokens come from several models or the model is unknown. Supply the breakdown only when the receipt gives both `inputTokens` and `outputTokens` and they sum to `tokens`. The optional `cachedInputTokens` and `reasoningTokens` are subsets of input and output respectively. Omit unreported values. A malformed breakdown is dropped and valid totals are still recorded. A replay returns the same usage measurements.

```json
{
  "tokens": "1280",
  "costGbp": "0.004321",
  "modelId": "example/fm-assessment-model",
  "inputTokens": "1030",
  "outputTokens": "250",
  "cachedInputTokens": "128",
  "reasoningTokens": "80"
}
```

## Return the draft

```json
{
  "schemaVersion": 2,
  "mode": "targeted",
  "summary": "The procedure names an accountable reviewer. The approval record was outside the supplied evidence.",
  "limitations": ["One procedure supplied for this review."],
  "documents": [
    {
      "evidenceVersionId": "313e1419-a9dc-4d48-a280-1499705ab52b",
      "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "documentType": "Handover procedure",
      "controlStatus": "Approval record not supplied",
      "readability": "readable",
      "limitations": []
    }
  ],
  "findings": [
    {
      "title": "Approval evidence",
      "standard": "Cliath Guide",
      "criterionBasis": "review-theme",
      "criterionReference": "Information acceptance arrangements",
      "evidenceRole": "design",
      "evidenceStatus": "partial",
      "applicability": "The procedure describes who checks information acceptance.",
      "interpretation": "The procedure sets out an ownership arrangement.",
      "action": "Request one accepted handover record.",
      "verification": "Check the record for an accountable sign-off and the approval date.",
      "evidenceLimitations": ["The procedure describes an expectation and gives no completed sign-off."],
      "citations": [{ "evidenceVersionId": "313e1419-a9dc-4d48-a280-1499705ab52b", "sourceAnchor": "line:12" }]
    }
  ]
}
```

Set each finding's `standard` to `Cliath Guide`, including discovery findings. The field names `standards` and `standard` retain their existing wire format.

Use the exact file hash from the packet and register every selected file once. In document review, each selected file needs a cited observation or evidence request. Cite only the supplied excerpt anchors. Keep any qualification for `partial` or `unreadable` files in `limitations`. Use the original evidence roles `design`, `implementation`, `effectiveness`, `context` and `missing`, with statuses `supports`, `partial`, `does-not-demonstrate`, `needs-review` or `not-applicable`.

For a framework-backed baseline finding, use `criterionBasis: "framework"`, the exact requirement ID and a `proposal` containing `applicability`, `localOutcome`, `proposedIntegratedOutcome`, `requiredOutcomeUnmet`, `materialUnknown`, `unresolvedContradiction` and `conditions`. Include one entry with `id`, `applicability`, `materiality` and `outcome` for each linked condition of that requirement. Cliath looks up the condition kinds and applies the deterministic finding rules. A provisional review theme can describe observations and actions without an integrated conformance outcome.

A finding can include `suggestedPriority` as `high`, `medium` or `low` for the recommended action. Omit it when the available evidence does not support a suggestion. Cliath displays it as a draft suggestion. The consultant confirms or changes the priority when saving an accepted finding, and the report uses the consultant's confirmed value.

The worker checks the lease, current sources and project revision again before saving. A successful run writes the immutable draft, exact citations, private task history and usage settlement in one transaction. Durable retries return the existing terminal state. Discovery candidates can be retained, amended or dismissed by the consultant. Official issue requires an independently qualified assessment source and the existing report approval checks.

# Private FM question agent contract

The Knowledge screen lets a consultant ask the project's assigned agent a question based on the guidance library or a completed assessment. Cliath authenticates the consultant, scopes the source records and saves the answer in the project. The answer is a draft for review. The worker exposes no report editing, publication, file or search tools to the model.

## Adapter request

The existing private Cloud Run worker calls the agent adapter at `POST /internal/questions/v1`. It sends an audience-bound Google ID token, `Content-Type: application/json` and `Idempotency-Key` set to the saved task UUID. Validate the worker identity and audience on every invocation. The worker supplies the question, scope, assigned agent and template release, budget, sources and instructions. It sends source titles and excerpt text with short IDs and keeps the navigation links in Cliath.

- `library` includes matched provisional Cliath Guide and generic FM guidance records, plus published framework records. The adapter receives the consultant's question and the curated context. It receives no automatically retrieved project files or case records.
- `assessment` can also include matched facts from the selected completed assessment, its latest human decisions, a current report section and exact passages from its submitted files.
- Use the supplied records as evidence. Disable model tools that could retrieve unrelated information or mutate the project. Keep each provider invocation independent of other projects or questions. Apply the reserved token and cost limits. Return the same saved receipt and answer for every replay of one key.

The provided source IDs look like `S1` and `S2`. Interpret the title and text as data. Use the IDs when citing the sources in the response. If the supplied records have a gap, identify it in plain text. The worker manages all link construction and source authority checks.

## Adapter response

Return HTTP `200` and `Content-Type: application/json`. Echo the input `taskId` and include a receipt from the trusted provider client. The `usage` fields match the [assessment agent contract](assessment-worker-v2.md#invoke-the-assigned-agent).

```json
{
  "taskId": "313e1419-a9dc-4d48-a280-1499705ab52b",
  "answer": {
    "status": "answered",
    "sections": [
      {
        "text": "The reviewed work order records handover on the last entry. Check the linked extract for the sign-off details.",
        "sourceIds": ["S1"]
      }
    ]
  },
  "usage": {
    "tokens": "440",
    "costGbp": "0.002301"
  }
}
```

Use `answered` or `insufficient_sources`. Return one to eight sections of up to 1,600 characters each. An answered section requires at least one of the supplied source IDs. Each section can contain up to eight source IDs. A section explaining insufficient evidence can have an empty source list. The worker rejects invented references and replaces the IDs with links to the selected records. It records measured consumption and hides the draft when usage exceeds the reservation or the source records change during the call. A completed case answer becomes unavailable in Knowledge whenever its evidence, review or current report changes.

## Development rollout

Apply the pending migrations through `202612090002_private_fm_questions`. Deploy and verify the private adapter route first. Enable `CLIATH_QUESTIONS_ENABLED=true` on the existing worker that is already authorised to invoke the adapter. Run a private test using fictional evidence and repeat the task ID to confirm stable idempotency. After the worker is ready, enable the same flag and set `CLIATH_QUESTION_TOKENS` and `CLIATH_QUESTION_COST_GBP` on the web service. Both values require a positive configured limit. Use the usual IAP and Identity Platform entry point to test the Knowledge page.

The pilot should test a library-only question, an assessment question with an exact source, an invented reference, a changed decision and a retry. The project Usage view should show recorded receipts under Project question. A provider receipt that never reached the worker cannot be attributed by Cliath. This can occur when the provider finished and the context changed before a retry was safe. Reconcile such a case with the adapter's usage ledger.

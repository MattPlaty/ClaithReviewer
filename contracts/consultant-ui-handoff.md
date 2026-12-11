# Cliath consultant UI and agent handoff

Verified against the repository and local checkout on 9 December 2026. The HTTP examples below describe the latest local implementation. The last verified hosted revision is the manual preparation pilot.

## What changes with the full frontend

| Area | Handoff guidance |
| --- | --- |
| T13 and T14 source | The repo stays `JumbleCrep/cliath`. Give the team the reviewed branch and commit containing the full local workbench and report implementation once published. The preparation branch remains the reference for the older hosted image. |
| Evidence and reports | Build against the example contracts in this document. The browser can change labels, layout and progress indicators while keeping the same evidence-version identifiers, source anchors and saved report-version links. |
| T09 and T14 local implementation | The assessment list links a task to its result by `taskId`. Matthew chose side-by-side standalone and integrated outcomes, plus agent-suggested priorities confirmed by consultants. New framework-backed baseline findings carry `reviewDetails.frameworkResult`. The reviewer filters by review state or confirmed priority. |
| Frontend-only deployment | Keep the browser's same-origin `/api` contract as the compatibility target. Move API execution and database access behind that boundary. The adapter stays on the private worker side with the two documented endpoints. Recheck IAP and Identity Platform authentication once the deployment is split. |
| T07 | Use the pinned 36-requirement / 82-condition framework. Continue reviewing Shared OKF as an independent, additive database migration. Published migration names and any new schema fields should be confirmed before deployment. |

## 1. Repository and frontend boundary

The private Next.js repository is [JumbleCrep/cliath](https://github.com/JumbleCrep/cliath). The repo owner can add an invited collaborator under **Settings → Collaborators → Add people**. Use a feature branch for changes. [GitHub access instructions](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/repository-access-and-collaboration/inviting-collaborators-to-a-personal-repository)

| Source | What it contains |
| --- | --- |
| [`main` at `c14bb07`](https://github.com/JumbleCrep/cliath/tree/c14bb07ac8d095a0e655377c514893a07c5bd1fe) | Published preparation UI and API baseline. |
| [`codex/migration-runner-permissions` at `0d3725b`](https://github.com/JumbleCrep/cliath/tree/0d3725b572a2ff95377b773cf2efa2a871fb5d96) | Source for the corrected preparation release bundle. This branch fixes the migration runner. It shares the preparation web code with `main`. |
| Latest local checkout | Workbench, evidence uploads, assessment intake, findings and human review, versioned reports and PDF/HTML/Markdown/JSON export, Knowledge, Usage and optional model-backed questions. These changes are ahead of the published branches. Start T13 and T14 from this checkout after it is shared and use the existing screens as the implementation base. |

The last verified London Cloud Run revision is `cliath-dev-web-00004-qtb` on 8 December. Its image digest is `sha256:6fa7aac5796bb426fec9b01890720075a7b38c027e402e19602540f9522fec1f`. The normal consultant page was visible on 9 December. Fresh Cloud Run and object-storage reads required Google reauthentication, so the current revision and the `t04/` and `t07/` proofs were unavailable for a fresh read. [Verified preparation deployment](../knowledge/plans/consultant-development-journey.md#test-the-hosted-manual-preparation-workflow)

The browser uses the Next.js pages under `src/app/(workspace)` and the components in `src/components`. It signs in and calls the same-origin Cliath JSON API. The Cloud Run web deployment also hosts the Node `/api` handlers and uses its own private PostgreSQL connection. To finish the frontend-only deployment boundary, move API execution and database access to a separately deployed private API. Keep the browser contract and IAP/Identity Platform handling stable through a same-origin forwarding or routing layer. The web service can then relinquish its database credentials, proxy and SQL role.

The local Consultant Workbench adaptation now exposes `search`, `review` and `reports` pages under `/projects/{projectId}`. `/assessments` remains the intake and request history path. Existing assessment review, evidence excerpt and report-version links still resolve. Review and Reports directories list completed assessments from the existing project assessment API. Matthew confirmed that the pilot opens one review screen after the agent finishes its batch, with each finding resolved individually.

The model runs behind the private worker and the colleague's adapter. The worker reads `CLIATH_ASSESSMENT_AGENT_ORIGIN` from its own runtime configuration. It calls the following two endpoints with a Google ID token bound to the adapter's audience. An opaque task ID is the idempotency key. Cliath authorises the project, leases the task, validates the adapter result and retains review and report authority. [Assessment adapter](assessment-worker-v2.md) · [Optional question adapter](question-worker-v1.md)

| Private adapter route | Request and response |
| --- | --- |
| `POST /internal/assessments/v2` | Receives the pinned project-agent context, assessment brief, selected source excerpts, framework and reserved budget. Returns `{ taskId, draft, usage }`. |
| `POST /internal/questions/v1` | Receives the project-assigned scope, bounded records and citation IDs. Returns `{ taskId, answer, usage }`. |

T04 is complete as reported for the bounded O03 smoke. The report gives Harness2 `68688175`, `gemini-3.8-flash` through `aiplatform.eu.rep.googleapis.com` with zero refinement, and `gemini-embedding-001` at 768 dimensions through London. EU model inference and London embedding are separate processing locations. Configure the adapter's model, endpoint and explicit embedding output dimension on the server. Verify the Cloud Run adapter identity, stable receipt replay, project isolation, and a result that conforms to the v2 contract before enabling web assessment intake. [Google model locations](https://docs.cloud.google.com/gemini/platform/resources/locations) · [Google embeddings API](https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/models/text-embeddings-api)

## 2. T03 and T09 browser API contracts

All routes below use `/api/projects/{projectId}`. The browser sends the same-origin IAP cookie plus `X-Cliath-Authorization: Bearer <Identity Platform token>`. JSON writes carry the app origin and `Content-Type: application/json`. The server derives identity, ownership and assigned agent. See [the complete API reference](../API.md).

### Evidence list and ingestion

`GET /evidence` returns this shape.

```json
{
  "files": [
    {
      "id": "313e1419-a9dc-4d48-a280-1499705ab52b",
      "documentId": "84cf1a0a-abc6-47ca-b09b-66e38bba0f99",
      "version": 1,
      "title": "Work-order register.pdf",
      "mediaType": "application/pdf",
      "byteSize": 8192,
      "state": "unscanned",
      "processingOutcome": null,
      "latest": true,
      "createdAt": "2026-12-09T08:30:00Z"
    }
  ],
  "uploadsEnabled": true
}
```

- `id` identifies the immutable file version. `documentId` identifies the file across replacements. `latest: false` means superseded. The latest version can be withdrawn.
- Raw `state` values are `unscanned`, `extracting`, `ready`, `quarantined`, `failed` and `withdrawn`. `uploading` belongs to the pending browser request. The app can label `failed` as needing attention and show the reason. `rejected` is the human finding decision or an HTTP upload rejection in its own context.
- `processingOutcome` is `null` until there is an outcome. Values include `ready`, `quarantined`, `integrity_mismatch`, `needs_ocr`, `unreadable`, `limit_exceeded`, `unavailable` and `discarded`.
- `POST /evidence` takes the original binary body with `Content-Type: application/octet-stream`, a UUID `Idempotency-Key`, a URI-encoded `X-Cliath-File-Name` and optional `X-Cliath-Replaces` containing the current version ID. It returns the version object directly. New writes return `201` and idempotent replays return `200`. The direct response may omit `processingOutcome`. Use the list to refresh status. File/type validation errors include a stable `error` code and usually a human-readable `message`. Examples include `evidence_type_unsupported`, `request_too_large` and `evidence_signature_invalid`.
- `GET /evidence/{evidenceVersionId}/extracts` returns `{ extracts: [{ id, anchor, content }] }`. `GET /evidence/{evidenceVersionId}/extracts/{chunkId}` returns one `{ excerpt: { id, anchor, content } }`. `GET /evidence/{evidenceVersionId}/file` returns the original attachment under the same authorization. Source access requires a current and ready version.

### Assessment intake and job status

`POST /assessments` with a new UUID `Idempotency-Key` takes the following body. The same key with an identical body recovers an existing request. A changed body with that key returns `409`.

```json
{
  "assessment": {
    "mode": "targeted",
    "title": "Asset handover review",
    "scope": "Fictional Building A handover",
    "audience": "internal",
    "standards": ["Cliath Guide"],
    "profile": "procedure-plan",
    "purpose": "Check who accepts the operational information."
  },
  "evidenceVersionIds": ["313e1419-a9dc-4d48-a280-1499705ab52b"]
}
```

New requests return `202` and replays return `200`. The body has `id`, `state`, `taskType`, `createdAt` and `created`. Ordinarily the new state is `pending_dispatch` and task type is `evidence_review`. Poll or refresh the Cliath API server. The browser has no Cloud Tasks access.

`GET /assessments` returns outstanding and failed requests separately from saved assessments.

```json
{
  "intakeEnabled": true,
  "requests": [
    {
      "id": "ad2d61fd-2da1-4637-86d8-6b7bd761085d",
      "title": "Asset handover review",
      "mode": "targeted",
      "state": "queued",
      "createdAt": "2026-12-09T08:31:00Z"
    }
  ],
  "assessments": [
    {
      "id": "0ee02eac-0c36-4703-9f58-38cc03abab68",
      "taskId": "75c780ae-517a-4bf5-8453-ba324ce34cdf",
      "title": "Earlier baseline review",
      "mode": "baseline",
      "createdAt": "2026-12-09T08:10:00Z"
    }
  ]
}
```

`requests[].state` is `pending_dispatch`, `queued`, `running`, `failed` or `cancelled`. A successful task moves from `requests` to a saved result under `assessments`. Match `assessments[].taskId` to the request `id`, then use `assessments[].id` for the review and report routes. The local workbench refreshes while active requests are visible and offers a link on completion. The general `GET /tasks` response is `{ tasks: [{ id, state, taskType, createdAt }] }` and includes `succeeded`.

### Finding, review and export

The following object is one entry in `GET /assessments/{assessmentId}` → `findings`. The outer object also contains `id`, `title`, `createdAt`, `mode`, `officialUseEligible`, `brief`, `summary`, `documents` and `limitations`.

```json
{
  "id": "5657c6d8-97bd-44c9-be24-98834001607e",
  "title": "Completion verification",
  "criterionReference": "O03",
  "outcome": "partly demonstrated",
  "interpretation": "The record shows completion. Supporting test evidence is outstanding.",
  "action": "Obtain a test result for the sampled work order.",
  "evidenceCurrent": true,
  "citations": [
    {
      "chunkId": "d2c14ec5-80d6-4b2c-af35-06989a73ecdd",
      "evidenceVersionId": "313e1419-a9dc-4d48-a280-1499705ab52b",
      "sourceAnchor": "page:2",
      "title": "Work-order register.pdf",
      "excerpt": "Work order marked complete, with test result pending."
    }
  ],
  "review": null,
  "reviewDetails": {
    "standard": "Cliath Guide",
    "criterionBasis": "framework",
    "candidate": false,
    "evidenceRole": "implementation",
    "evidenceStatus": "partial",
    "suggestedPriority": "high",
    "applicability": "The assessed scope includes maintenance completion records.",
    "verification": "Compare the record with a dated test result.",
    "evidenceLimitations": ["One work order sampled."],
    "frameworkResult": {
      "applicability": "applicable",
      "localOutcome": "demonstrated",
      "integratedOutcome": "partly demonstrated"
    }
  }
}
```

- `reviewDetails` can be `null` on older findings. Evidence roles are `design`, `implementation`, `effectiveness`, `context` and `missing`. Evidence statuses are `supports`, `partial`, `does-not-demonstrate`, `needs-review` and `not-applicable`. `applicability` inside `reviewDetails` is an explanation. A provisional `review-theme` and discovery candidates carry their own labels.
- `outcome` is `demonstrated`, `partly demonstrated`, `not demonstrated` or `unknown`. For a framework-backed baseline finding it is the calculated integrated outcome. The local release exposes the validated standalone outcome, the deterministic integrated outcome and structured applicability (`applicable`, `pending`, `not applicable`) under optional `reviewDetails.frameworkResult`. Its outcome fields can be `null` when no outcome applies. Older records and provisional review themes omit the object. The existing worker proposal already supplies the inputs, so the colleague's adapter request and response stay on v2.
- `reviewDetails.suggestedPriority` is an optional `high`, `medium` or `low` suggestion. `review.priority` is the consultant's confirmed value or `null`. Consultants can select a different value. Rejected findings carry no confirmed priority. Newly saved report versions and exports include the recorded human value.
- `evidenceVersionId`, `chunkId` and `sourceAnchor` are the stable citation fields. Join the evidence list on its `id` if the UI also needs `documentId`. When cited evidence is superseded or withdrawn the returned `title` and `excerpt` are `null`. Typical anchors are `page:2`, `line:12`, paragraph references and sheet/row references generated by the parser.
- `POST /assessments/{assessmentId}/findings/{findingId}/review` takes `{ decision, reviewDate, note?, previousRevision, priority? }`. Valid decisions are `accepted`, `accepted-with-amendment`, `rejected`. Date is `YYYY-MM-DD`. Start `previousRevision` at `0`, then pass the saved `revision`. Responses return `{ revision, reviewerName, reviewDate, decision, note, priority }`. Amendments and rejections require a note. If the agent suggested a priority, acceptance requires a confirmed priority. The server checks source readiness and derives the reviewer identity.
- `GET /assessments/{assessmentId}/report` returns `{ report, versions, latestVersion, issueBlockers, stale }`. Create the first draft by posting `{ previousVersion: 0 }`. Each subsequent section or document-control mutation uses the current version. Export the pinned version through `GET /assessments/{assessmentId}/report/versions/{reportId}/file/{format}` with `pdf`, `html`, `md` or `json`. Fetch with the normal token and IAP session. The application is the authority on report issuance and reviewed content.

## 3. T07 migration handoff and current columns

Treat `t07/002_shared_okf_and_indexes.sql` as a proposal for review. The last verified managed database has the prepared base through `202612080002_manual_review_readiness`. The local source has 15 ordered migrations through `202612090003_review_priorities`. Review the draft against those migrations and verify the currently deployed migration history before scheduling the change.

| Table | Columns defined by the current migration source |
| --- | --- |
| `public.retrieval_chunks` | `id uuid`, `consultant_id uuid`, `client_workspace_id uuid`, `project_id uuid`, `evidence_version_id uuid`, `source_anchor text`, `content text`, `embedding_model text`, `embedding_version text`, `embedding vector(768)` nullable, `search_vector tsvector` nullable. The composite foreign key ties the chunk to the same consultant, workspace, project and evidence version. The keyword GIN index is `project_chunk_keywords` and the project/version index is `project_chunk_boundary`. |
| `public.agent_template_releases` | `id uuid`, `version text` unique, `framework_release_id uuid`, `knowledge_version text`, `instructions text`, `published_at timestamptz(6)` nullable. `public.project_agents.template_release_id` points to the assigned release. Previously assigned projects retain their pinned template. |

1. Review the draft SQL against the actual migration history and the local 15-migration tree. Resolve overlapping indexes, constraints and policies before standardizing the new file. Keep the composite project boundaries and RLS on private retrieval. Use a separate versioned release for shared, approved, generalized knowledge. Client passages, case identifiers, raw embeddings and private memory remain private. Preserve compatible existing vector data and pin both `embedding_model` and `embedding_version` for semantic search.
2. Put the reviewed delta in a new Prisma migration folder with `migration.sql` after `202612090003_review_priorities`. Test upgrade from the hosted baseline and clean initialization under the migration identity. Verify absent and cross-project access, published-only shared knowledge, input and query vector dimensions, and repeated imports. Confirm index usefulness with a representative retrieval query plan under the existing source scope.
3. Build a new `cliath-dev-migrate` image from the reviewed source, preview its digest change in Terraform, run the existing `check` mode, then use its explicit `deploy` mode once the preview is reviewed. The job executes `prisma migrate deploy` against the private database. Verify the applied migration record, columns, indexes, RLS and seed counts before enabling the application feature flags. [Existing migration runner](../tools/migration-job/run.mjs) · [Verified Cloud Shell migration sequence](../knowledge/plans/consultant-development-journey.md#apply-the-manual-preparation-migrations)

Run the following read-only catalog query against database `cliath` to verify the names and types. The local source and last verified migration history establish the expected contract; this query checks the live catalog directly.

```sql
SELECT relation.relname AS table_name,
    attribute.attname AS column_name,
    pg_catalog.format_type(attribute.atttypid, attribute.atttypmod) AS data_type,
    NOT attribute.attnotnull AS nullable
FROM pg_catalog.pg_attribute AS attribute
JOIN pg_catalog.pg_class AS relation ON relation.oid = attribute.attrelid
JOIN pg_catalog.pg_namespace AS schema_namespace ON schema_namespace.oid = relation.relnamespace
WHERE schema_namespace.nspname = 'public'
    AND relation.relname IN ('retrieval_chunks', 'agent_template_releases')
    AND attribute.attnum > 0 AND NOT attribute.attisdropped
ORDER BY relation.relname, attribute.attnum;

SELECT migration_name, finished_at
FROM public._prisma_migrations
WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
ORDER BY migration_name;
```

For `gemini-embedding-001` set `outputDimensionality: 768` on REST requests, or the equivalent SDK field, and use matching embedding model/version settings for index and query generation. Its full default output is 3,072 dimensions. The application schema accepts 768. Current keyword retrieval is independent of the provider. The hosted embedding pipeline still needs qualification. [Google embedding dimensions](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/embeddings/get-text-embeddings)

## 4. Canonical Cliath v0.2 source

The exact product source is already in the private repository. Run the versioned importer against the whole pinned `framework/` directory. The two structured files contain 36 requirements and 82 linked conditions. The importer also verifies the framework Markdown and decision-rule CSV before publishing the immutable `Cliath` `0.2` record. An identical published release is reused. A different source hash requires a deliberate release. The framework supplies Cliath assessment criteria, with independent practitioner validation still open. [Pinned framework directory](https://github.com/JumbleCrep/cliath/tree/0d3725b572a2ff95377b773cf2efa2a871fb5d96/framework) · [Importer](../src/server/framework-import.ts)

| Importer source | SHA-256 |
| --- | --- |
| [`framework/Cliath-Framework-v0.2.md`](../framework/Cliath-Framework-v0.2.md) | `7cc53d8be30b279db71ec73f02a513b62dfc677671b9d1682a5ae193ea16dd2a` |
| [`framework/registers/requirements.json`](../framework/registers/requirements.json) | `22ccd841c0e67b9795be1924af23478f53f776dc826c07047fad97ae826f664e` |
| [`framework/registers/linked-conditions.json`](../framework/registers/linked-conditions.json) | `2ee4fccace65f910641f79672b2effe1324c80f637b4ddc9eae43777546f4744` |
| [`framework/registers/decision-rule-cases.csv`](../framework/registers/decision-rule-cases.csv) | `0a5b536ab16be40c536d7b941d779d74c0f5ee884026759c4dd56a3662962a50` |

Run the import under the authorized migration or import identity. Confirm the intended development framework/template state before publishing a template. Bind a reviewed, generalized Shared OKF release to a new template version after T07 is qualified. The web login reads published versions through the application permission boundary.

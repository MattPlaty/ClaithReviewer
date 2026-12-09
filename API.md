# Cliath backend interface

All routes are under `/api`. Requests require an Identity Platform bearer token verified for the configured project/tenant, verified email, completed MFA, non-revoked identity and an active provisioned account. The runtime denies access when configuration is incomplete.

The browser sends `X-Cliath-Authorization: Bearer <token>` alongside the same-origin IAP session cookie. Direct API clients can use `Authorization: Bearer <token>`. Both headers use the same token verification and account checks.

Mutations require the configured `Origin`. JSON bodies use `Content-Type: application/json` and are limited to 64 KiB. Evidence uploads use a separate bounded binary body. Unsupported fields are rejected; actor, owner and agent assignments are derived by the server. Responses use `Cache-Control: no-store`. Unknown or restricted resources receive a neutral unavailable response.

`GET /account` returns the signed-in account's `role` after the same active-account and identity checks. The browser uses the value to select the consultant or administration view.

## Consultant routes

| Method and route | Body or response |
|---|---|
| `GET /workspaces` | `{ workspaces: [...] }` for the current consultant. |
| `POST /workspaces` | `{ clientName, description? }`. |
| `GET /workspaces/:workspaceId/projects` | `{ projects: [...] }`. |
| `POST /workspaces/:workspaceId/projects` | `{ name, scopeDescription? }`; returns the project and its new agent assignment. |
| `GET /projects/:projectId` | Project metadata and assigned template/knowledge versions. |
| `PATCH /projects/:projectId/state` | `{ state, recordVersion }`; state is `open`, `closed` or `archived`. |
| `PATCH /projects/:projectId/preparation` | `{ readyForManualReview, recordVersion }`; updates manual readiness in an open project. |
| `GET /projects/:projectId/memory` | `{ entries: [{ id, kind, content, createdAt }] }` with up to 100 recent messages in chronological order. |
| `POST /projects/:projectId/memory` | Takes `{ content }` and returns `{ id, kind, content, createdAt }` for the new consultant message. |
| `GET /projects/:projectId/evidence-references` | `{ references: [...] }`; private preparation metadata. |
| `POST /projects/:projectId/evidence-references` | `{ title, evidenceType, sourceReference, note? }`; requires an open project. |
| `GET /projects/:projectId/evidence` | Uploaded file versions and whether upload storage is configured. |
| `POST /projects/:projectId/evidence` | Binary upload with `Idempotency-Key`, `X-Cliath-File-Name` and optional `X-Cliath-Replaces`. |
| `POST /projects/:projectId/evidence/search` | Read-only `{ query }` in the JSON body, with the configured application Origin. Returns `{ matches }` from current, ready evidence in this project. Maximum query length is 2,000 characters. |
| `GET /projects/:projectId/evidence/:versionId/extracts` | Extracted content with source anchors for a current, ready version. |
| `GET /projects/:projectId/evidence/:versionId/extracts/:chunkId` | One exact extract from that current evidence version. |
| `GET /projects/:projectId/evidence/:versionId/file` | Authenticated attachment with the original bytes of a current, ready version. |
| `POST /projects/:projectId/evidence/:versionId/withdraw` | `{}`; withdraws the version from evidence search, source access and new review requests. |
| `GET /projects/:projectId/assessments` | `{ assessments, requests, intakeEnabled }`. Each saved assessment includes `taskId` to match the request ID and its own `id` for review and reports. |
| `GET /projects/:projectId/usage?days=30` | Processing counts for the latest versions, current reservations, request status, measured usage, daily totals, workflow and model breakdowns and the 20 latest receipts in the selected period. Periods are 7, 30 or 90 UTC calendar days, including today. |
| `POST /projects/:projectId/knowledge` | Read-only `{ scope, query?, assessmentId? }` search and guided FM checks. Use `library` for standards guidance and the project's published framework or `assessment` with a completed assessment ID for its findings, reviews, report and evidence. An empty query browses the records and relationships. |
| `GET /projects/:projectId/questions?assessmentId=:id` | Returns availability and recent saved questions from the selected assessment. Omit the assessment ID for library questions. |
| `POST /projects/:projectId/questions` | `{ scope, question, assessmentId? }` with an `Idempotency-Key` UUID. Submits a private model-backed question and reserves its configured budget. |
| `GET /projects/:projectId/questions/:questionId` | Returns status and the saved answer with source links when its assessment records still match the source basis. |
| `POST /projects/:projectId/assessments` | `{ assessment, evidenceVersionIds }` with an `Idempotency-Key` UUID. Records a scoped baseline, targeted or discovery request when assessment intake is configured. |
| `GET /projects/:projectId/assessments/:assessmentId` | The saved assessment brief, document register, findings, current cited extracts and latest human decisions. New framework-backed baseline findings carry optional `reviewDetails.frameworkResult` with `applicability`, `localOutcome` and `integratedOutcome`. |
| `POST /projects/:projectId/assessments/:assessmentId/findings/:findingId/review` | `{ decision, reviewDate, note?, previousRevision, priority? }`; saves a new review revision for an open project. Accepting a finding with a suggestion requires a confirmed priority of `high`, `medium` or `low`. |
| `GET /projects/:projectId/assessments/:assessmentId/report` | Latest saved version, version history and current issue blockers. |
| `POST /projects/:projectId/assessments/:assessmentId/report` | `{ previousVersion }`; creates a saved 32-section draft from the current assessment and review. |
| `PATCH /projects/:projectId/assessments/:assessmentId/report/section` | `{ previousVersion, index, body }`; saves the edited narrative as a new draft version. Section indices start at zero. |
| `PATCH /projects/:projectId/assessments/:assessmentId/report/document-control` | `{ previousVersion, fields }`; saves revised document control and retains manual narrative edits. |
| `POST /projects/:projectId/assessments/:assessmentId/report/issue` | `{ previousVersion, confirmIssue: true }`; issues a new locked version when all issue checks pass. |
| `GET /projects/:projectId/assessments/:assessmentId/report/versions/:reportId` | One recorded version within the selected project and assessment. |
| `GET /projects/:projectId/assessments/:assessmentId/report/versions/:reportId/file/:format` | An authenticated attachment in `pdf`, `html`, `md` or `json`. |
| `GET /projects/:projectId/tasks` | Up to 100 recent task summaries. |
| `POST /projects/:projectId/tasks` | Unavailable in production until dispatch, budgets and execution are qualified. |

The task repository already supports `project_question` with `{ question }` and `evidence_review` with `{ evidenceVersionIds }`. An `Idempotency-Key` UUID is required at the HTTP boundary when intake is enabled. A repeated identical request returns the original task; a changed request with the same key is rejected. Its initial state is `pending_dispatch`.

The [project assessment worker contract](contracts/assessment-worker-v2.md) defines the three-mode intake and agent result. The worker leases an existing task, uses its pinned template and current selected files, and validates the returned scope, exact source anchors and budget. A separate [private dispatcher](tools/assessment-service/README.md) delivers the saved task ID to the worker via Cloud Tasks. Web assessment intake requires the explicit feature switch and per-task budget configuration. The [O03 development contract](contracts/agent-review-v1.md) covers the earlier single-requirement exercise.

Evidence references describe where a consultant can find a source. Evidence review accepts eligible file version IDs from the evidence ingestion pipeline.

For file upload, send `Content-Type: application/octet-stream`, a fresh UUID as `Idempotency-Key` and the percent-encoded base file name as `X-Cliath-File-Name`. Set `X-Cliath-Replaces` to the current version ID when replacing a file. Reuse the request identifier when retrying the same upload. A conflicting request or replacement returns `409`. The web runtime reserves the private object and checks its stored generation, size and SHA-256 before reusing an existing upload or downloading the original.

For evidence search, send `Content-Type: application/json` with `{ "query": "search phrase" }`. Use the request body for the phrase. The previous GET endpoint returns `405` with `Allow: POST`. Update callers before deploying the new route. Requests that still put the phrase in the URL can expose it to infrastructure logs, and earlier logs follow their configured retention.

UTF-8 text, Markdown and CSV are limited to 512 KiB and produce line anchors. PDF, DOCX and XLSX are limited to 8 MiB. The upload transaction queues them for scanning and extraction. Only successful processing makes the current version searchable and available for assessment or download. The file list can return `processingOutcome` when the job has completed, including an OCR requirement, processing limit or quarantine. File upload and download fail closed when the runtime has no configured evidence bucket. Withdrawal leaves the private original retained and removes it from ordinary retrieval. A withdrawn replacement does not make older versions eligible again.

The [private evidence processor](tools/evidence-processor/README.md) has no consultant API endpoint. It leases one stored source, reads its pinned generation, checks size and SHA-256, and sends the verified bytes to the private parser. The database checks project authority, lease age, file state and extract provenance again before publishing the anchored text. Transient failures retry under a fresh lease up to three processing attempts.

The development O03 worker stores an immutable assessment with a work-order finding and a citation to the exact selected extract. The human review decision can be `accepted`, `accepted-with-amendment` or `rejected`. Amendments require replacement wording. Rejections require a reason. The reviewer name comes from the signed-in application account, and the submitted review date must be a valid calendar date. Use `previousRevision: 0` for the first decision. A concurrent edit produces a conflict so the client can reload the finding before saving again.

When a cited version is withdrawn or an updated version is recorded, `evidenceCurrent` becomes false and the older extract is omitted. The latest recorded decision remains visible as history. Only a current finding can receive a new decision.

Knowledge requests send search terms in the body rather than in the URL. The selected assessment limits searchable evidence to the current, ready versions submitted for that assessment. The response returns up to twelve assessment records and eight exact extracts per keyword search. A finding reference such as `F-001` links straight to its outcome, latest named decision and available citations. Report search links to the version and section it matched. A report whose review or evidence changed remains in report history and is excluded from search results.

The Knowledge response can include deterministic `guidance` sourced from the FM library. An assessment question still searches only the selected case and links to its saved records. Guidance opens publisher records and provides checks to carry out. Client-specific conformity questions require review of the assessment's criteria and evidence. Knowledge queries accept up to 600 characters and do not invoke a provider.

Private questions use the same assignment, queue and ledger as assessment requests. A library question receives only curated context automatically. Assessment questions only receive excerpts and saved records from one current assessment within the project. The adapter returns cited plain-text sections and a usage receipt. The application preserves the question and answer as private task history and stops returning stale assessment answers. Refer to the [question adapter contract](contracts/question-worker-v1.md) for the source format and rollout checks.

The usage response counts requests by their creation date and provider receipts by their recorded date. The current reservations and processing snapshot are independent of that period. Consumption includes provider receipts on completed, failed or cancelled tasks. Unreported model breakdowns are `null`. Costs and token totals are strings to preserve precision. The project view returns operational counts and metadata without evidence names, prompts, findings or assessment titles.

Reports preserve each saved version. `previousVersion: 0` creates the first draft. Every later mutation takes the latest version number. The draft summary and evidence register use current accepted and amended findings. A changed review or cited evidence makes an earlier draft stale. Create a fresh draft to use that new assessment basis. Issued versions preserve their frozen text and citation identities. The original evidence link still requires a current authorised project session.

Issue requires complete document control, a current named and dated decision on every finding, an approved assessment source and confirmation by the signed-in consultant. The synthetic development source is eligible for drafts. PDF, HTML and Markdown use the same saved report sections. File requests require the same application authorisation and IAP session as other protected routes.

Service-level field bounds are technical defaults: client/project names 200 characters, descriptions 4000, scope/questions 8000 and consultant messages 16000. No total storage, file-size or model-spending limit is implied by these text limits.

## Administration routes

| Method and route | Behaviour |
|---|---|
| `GET /admin/consultants` | Consultant account/state, open-project count, allowance, total reserved tokens and recorded consumed usage/cost. |
| `PATCH /admin/consultants/:accountId/allowance` | `{ maximumOpenProjects }`; audited, nonnegative integer. |
| `PATCH /admin/consultants/:accountId/state` | `{ state }`; `invited`, `active` or `suspended`; audited. |

These routes do not return workspace/client names, evidence, conversations, prompts or findings. Total reserved tokens are historical reservations, not a settled outstanding balance. Cost values reflect recorded ledger events; no live model-accounting qualification is claimed.

## Validation boundary

The automated API tests inject a synthetic identity verifier while using actual PostgreSQL policies and services. Separate claim checks preserve the existing identity boundaries. Real provider sign-in, MFA recovery and session-cookie flows still require integration and live qualification.

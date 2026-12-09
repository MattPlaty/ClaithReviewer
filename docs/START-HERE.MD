Cliath is an ISO 41001-led facilities management assessment workbench. Consultants organise evidence in private client workspaces, request assessments, review findings and prepare reports.

[Start here](docs/START-HERE.md) for local setup, project architecture and the agent integration guide.

## Where to work

| Area | Start here |
|---|---|
| Workbench and web API | `src/` and [API.md](../API.md) |
| Database schema and migrations | `prisma/` |
| Assessment dispatcher and worker | [Assessment service guide](../tools/assessment-service/README.md) |
| Evidence scanning and extraction | [Evidence processor guide](../tools/evidence-processor/README.md) |
| Agent adapter integration | [Assessment contract](../contracts/assessment-worker-v2.md) and [question contract](../contracts/question-worker-v1.md) |
| Application and API tests | `tests/` |

## Run the application locally

Use Node.js 22.18 or later in the 22 series, or Node.js 24.3 or later. From the repository root, run `npm ci` to install the pinned dependencies and `npm run dev` to start the Workbench. See `.env.example` for the settings the application expects. Keep local credentials out of Git and use fictional records when testing.

Run `npm test`, `npm run typecheck` and `npm run build` before requesting a review. After the build, `npm run verify:built-api` checks that protected routes fail safely when configuration is absent.

## Project boundaries

A client workspace contains several projects. Each project has its own agent assignment and pinned template version. The worker sends the adapter only the evidence selected for that project. Keep agent sessions, caches and retained context scoped to that assignment. Application administrators manage access and usage through the operational admin screens.

## Development deployment

The Workbench pilot is on Cloud Run revision `cliath-dev-web-00005-vzc` in `conductor-482512`, region `europe-west2`. The private development database has all 15 migrations through `202612090003_review_priorities`. The private agent connection still needs a hosted test. Use fictional evidence for that first assessment and verify that retrying the same task returns the same draft and usage receipt.

## Make a change

Create a branch and open a pull request. For an adapter change, link the affected contract and include a fictional test result. If the change crosses the app, database and adapter, describe the rollout order in the pull request.

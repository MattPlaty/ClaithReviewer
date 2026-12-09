# Private Cliath assessment services

One image runs two private Cloud Run services. The dispatcher takes eligible tasks from PostgreSQL and sends only their IDs to Cloud Tasks. The worker accepts authenticated deliveries, loads the assigned project's selected evidence and template, and calls the private agent adapter. The web application writes the task and its reservation before either service acts.

```sh
docker build -f tools/assessment-service/Dockerfile -t cliath-assessment-service:local .
```

Apply the pending migrations through `202612090002_private_fm_questions` with the existing migration job before qualifying the services. `202612080008_assessment_dispatch` adds delivery state to the existing assessment lease table. A lost queue response reuses the same Cloud Tasks name. If a confirmed delivery never reaches a terminal state, reconciliation can create a new delivery with a different Cloud Tasks name. Both deliveries use the same database task ID and provider idempotency key. The usage migration preserves older receipt totals and adds optional model details. The private question migration adds leased access to the selected assessment's review and report records.

## Development configuration

Check current Google Cloud and Terraform inventories before creating any of these resources. The existing development project is `conductor-482512`, with its services and Cloud SQL instance in `europe-west2`. The names here are proposed for the guided infrastructure exercise.

The 8 December read-only check found `cliath-dev-web-00004-qtb` serving all pilot traffic. Cloud Run is enabled. Cloud Tasks and Cloud Scheduler are disabled. The London subnet `cliath-dev-london` has Private Google Access switched off. The first Console exercise is to enable **Cloud Tasks API** and **Cloud Scheduler API** for the existing project, then verify both entries under **APIs & Services → Enabled APIs & services**. Review the subnet Terraform before enabling the network path for the worker to reach the internal adapter.

| Identity | Required access |
| --- | --- |
| `cliath-dev-assess-dispatch` | Cloud SQL IAM login with `SET ROLE cliath_assessment_dispatcher`. Grant Cloud SQL Client and Instance User for `cliath-dev-postgres-private`, Cloud Tasks Enqueuer on the assessment queue, and Service Account User on the delivery identity. The database role can lease and confirm dispatch records. |
| `cliath-dev-assess-worker` | Cloud SQL IAM login with `SET ROLE cliath_worker`. Grant Cloud SQL Client and Instance User for `cliath-dev-postgres-private`, plus Cloud Run Invoker on the private agent adapter. |
| `cliath-dev-assess-scheduler` | Cloud Run Invoker on `cliath-dev-assess-dispatch` for the scheduled HTTP call. |
| `cliath-dev-assess-delivery` | Cloud Run Invoker on `cliath-dev-assess-worker` for the Cloud Tasks delivery. |

Verify that the Google-managed Cloud Tasks and Cloud Scheduler service agents carry their documented roles. The assessment service checks the numeric `uniqueId` of its intended calling service account as the signed token subject. Look it up on the service account details or with `gcloud iam service-accounts describe ACCOUNT_EMAIL --format='value(uniqueId)'`. [Cloud Tasks HTTP authentication](https://docs.cloud.google.com/tasks/docs/creating-http-target-tasks) · [Cloud Scheduler HTTP authentication](https://docs.cloud.google.com/scheduler/docs/http-target-auth) · [Google ID token types](https://docs.cloud.google.com/docs/authentication/token-types#id)

Deploy the two assessment services with internal ingress, Cloud Run Invoker IAM enforcement, zero minimum instances and their canonical `run.app` URLs. Cloud Tasks and Cloud Scheduler in the same project can use those URLs with internal ingress. Use the existing private VPC pattern for Cloud SQL and a loopback Cloud SQL Auth Proxy sidecar in automatic IAM mode. Have the main container wait for the proxy startup probe. The worker also needs a private network path to the colleague's Cloud Run adapter. Confirm Direct VPC egress and Private Google Access for that call. [Cloud Run ingress](https://docs.cloud.google.com/run/docs/securing/ingress) · [Private Cloud Run networking](https://docs.cloud.google.com/run/docs/securing/private-networking)

| Runtime setting | Dispatcher | Worker |
| --- | --- | --- |
| `CLIATH_ASSESSMENT_SERVICE_MODE` | `dispatch` | `worker` |
| `CLIATH_ASSESSMENT_SERVICE_ORIGIN` | Dispatcher `run.app` origin | Worker `run.app` origin |
| `CLIATH_ASSESSMENT_CALLER_SUBJECT` | Scheduler account numeric `uniqueId` | Delivery account numeric `uniqueId` |
| `DATABASE_URL` | Dispatcher IAM login via `127.0.0.1:5432/cliath` | Worker IAM login via `127.0.0.1:5432/cliath` |
| `CLIATH_ASSESSMENT_QUEUE` | `projects/conductor-482512/locations/europe-west2/queues/cliath-dev-assessments` | |
| `CLIATH_ASSESSMENT_TASK_ACCOUNT` | Full delivery account email | |
| `CLIATH_ASSESSMENT_WORKER_ORIGIN` | Worker `run.app` origin | |
| `CLIATH_ASSESSMENT_AGENT_ORIGIN` | | Colleague's private adapter `run.app` origin |
| `CLIATH_QUESTIONS_ENABLED` | | Enable once the adapter also supports the private questions route |

For example, the dispatcher's passwordless database URL is `postgresql://cliath-dev-assess-dispatch%40conductor-482512.iam@127.0.0.1:5432/cliath`. The worker's SQL login uses its own service account name. Grant role membership with `INHERIT FALSE, SET TRUE` so each login can switch into only its intended application role. The process refuses to start with a missing caller, missing service configuration or an off-loopback database URL.

## Pilot verification

1. Build and record the image digest. Review the IAM preview before applying it. Confirm both services start on their `startup` probes and require the intended identities. The HTTP app's `/healthz` confirms listening, while a successful database-backed tick confirms SQL connectivity.
2. In Cloud Tasks, start with a queue in `europe-west2`, one concurrent delivery for the pilot and a bounded retry policy. A reasonable starting point is 10 attempts, 1,200 seconds retry duration, 30 seconds minimum backoff and 180 seconds maximum backoff. The task deadline is 150 seconds and the agent call is limited to two minutes. Set the worker service timeout above the task deadline. [Queue retry configuration](https://docs.cloud.google.com/tasks/docs/configuring-queues)
3. In Cloud Scheduler, use `POST` to the dispatcher's `/internal/assessment-dispatch` route with OIDC. Set the OIDC audience to the dispatcher origin without the path. Test one manual run first. For an active pilot, a two-minute schedule keeps pending requests moving. An empty tick should acknowledge successfully. Configure 180-second HTTP timeouts for the dispatcher and Scheduler so a bounded batch can finish.
4. Verify the adapter against the [assessment contract](../../contracts/assessment-worker-v2.md). Check that repeating an `Idempotency-Key` recovers the same result and receipt. Then set the web service's `CLIATH_ASSESSMENTS_ENABLED=true`, `CLIATH_ASSESSMENT_TOKENS` and `CLIATH_ASSESSMENT_COST_GBP` to the agreed pilot limits. These settings enable requests from the already restricted pilot. They do not grant report issue eligibility.
5. Submit one fictional assessment as a consultant, run dispatch and check the queue and project status. Verify one model receipt, a grounded draft, exact source and one budget settlement. Open Usage and reconcile the tokens and cost against the adapter receipt. Repeat the delivery, try an identity without the invoker grant and repeat from a separate project. Keep real evidence out of the exercise until those checks and the document-processing pilot pass.
6. Qualify the [private question route](../../contracts/question-worker-v1.md) on the same worker. Verify the adapter supports the separate question packet before enabling the web feature flag and question budget. Confirm a standards-library answer and a case answer show their own source links and settle receipts separately.

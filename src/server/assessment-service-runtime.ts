import { assessmentQueueConfiguration, googleAssessmentQueue } from "./assessment-cloud-tasks.ts";
import { cloudAssessmentAgent, cloudQuestionAgent } from "./assessment-agent-transport.ts";
import { assessmentService } from "./assessment-service.ts";
import { cloudRunCaller } from "./cloud-run-caller.ts";
import { canonicalCloudRunOrigin } from "./cloud-run-identity.ts";
import { workloadToken } from "./google-workload-token.ts";
import { connectDatabase } from "./pg-database.ts";

function assessmentDatabaseUrl(value: string | undefined) {
  try {
    if (!value) return null;
    const database = new URL(value);
    if (!["postgres:", "postgresql:"].includes(database.protocol) || database.hostname !== "127.0.0.1" ||
        database.port !== "5432" || database.pathname !== "/cliath" || !database.username || database.password ||
        database.search || database.hash) return null;
    return database.href;
  } catch {
    return null;
  }
}

export function assessmentServiceConfiguration(environment: NodeJS.ProcessEnv) {
  const origin = canonicalCloudRunOrigin(environment.CLIATH_ASSESSMENT_SERVICE_ORIGIN);
  const caller = environment.CLIATH_ASSESSMENT_CALLER_SUBJECT;
  const databaseUrl = assessmentDatabaseUrl(environment.DATABASE_URL);
  const port = Number(environment.PORT ?? "8080");
  if (!origin || !caller || !/^\d{15,30}$/.test(caller) || !databaseUrl ||
      !Number.isInteger(port) || port < 1 || port > 65535) return null;
  const common = { origin, caller, databaseUrl, port };

  if (environment.CLIATH_ASSESSMENT_SERVICE_MODE === "dispatch") {
    const queue = assessmentQueueConfiguration(environment.CLIATH_ASSESSMENT_QUEUE, environment.CLIATH_ASSESSMENT_WORKER_ORIGIN,
      environment.CLIATH_ASSESSMENT_TASK_ACCOUNT);
    return queue && queue.workerOrigin !== origin ? { ...common, mode: "dispatch" as const, queue } : null;
  }
  if (environment.CLIATH_ASSESSMENT_SERVICE_MODE === "worker") {
    const agentOrigin = canonicalCloudRunOrigin(environment.CLIATH_ASSESSMENT_AGENT_ORIGIN);
    return agentOrigin && agentOrigin !== origin ? { ...common, mode: "worker" as const, agentOrigin,
      questionsEnabled: environment.CLIATH_QUESTIONS_ENABLED === "true" } : null;
  }
  return null;
}

export function configureAssessmentService(environment: NodeJS.ProcessEnv) {
  const configuration = assessmentServiceConfiguration(environment);
  if (!configuration) return null;
  const { database, close } = connectDatabase(configuration.databaseUrl);
  const verifyCaller = cloudRunCaller(configuration.origin, configuration.caller);
  const handler = configuration.mode === "dispatch"
    ? assessmentService({ mode: "dispatch", database, verifyCaller, enqueue: googleAssessmentQueue(configuration.queue, workloadToken()) })
    : assessmentService({ mode: "worker", database, verifyCaller,
      executeAgent: cloudAssessmentAgent(configuration.agentOrigin),
      executeQuestion: configuration.questionsEnabled ? cloudQuestionAgent(configuration.agentOrigin) : undefined,
    });
  return { origin: configuration.origin, port: configuration.port, handler, close };
}

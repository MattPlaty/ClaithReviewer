import { connectDatabase } from "./pg-database.ts";
import { identityPlatform } from "./identity-platform.ts";
import { workloadToken } from "./google-workload-token.ts";
import { apiReply, createApiRouter } from "./api-router.ts";
import { googleEvidenceStorage, validEvidenceBucket } from "./evidence-storage.ts";
import { configuredAssessmentReservation, configuredQuestionReservation } from "./agent-task-service.ts";

export function runtimeConfiguration(environment: NodeJS.ProcessEnv) {
  if (environment.CLIATH_API_ENABLED !== "true" || !environment.DATABASE_URL ||
      !environment.CLIATH_IDENTITY_PROJECT || !environment.CLIATH_IDENTITY_TENANT ||
      !environment.CLIATH_APP_ORIGIN) {
    return null;
  }

  try {
    const applicationUrl = new URL(environment.CLIATH_APP_ORIGIN);
    const databaseUrl = new URL(environment.DATABASE_URL);

    if (applicationUrl.protocol !== "https:" || applicationUrl.username || applicationUrl.password ||
        applicationUrl.pathname !== "/" || applicationUrl.search || applicationUrl.hash ||
        !["postgres:", "postgresql:"].includes(databaseUrl.protocol)) {
      return null;
    }

    return {
      databaseUrl: environment.DATABASE_URL,
      applicationOrigin: applicationUrl.origin,
      identityProject: environment.CLIATH_IDENTITY_PROJECT,
      identityTenant: environment.CLIATH_IDENTITY_TENANT,
    };
  } catch {
    return null;
  }
}

let configuredRouter: ReturnType<typeof createApiRouter> | undefined;

/** No preview identities, public-demo accounts or fallback grants exist here. */
export async function handleApplicationRequest(request: Request): Promise<Response> {
  const configuration = runtimeConfiguration(process.env);

  if (!configuration) {
    return apiReply(503, { error: "application_not_configured" });
  }

  if (!configuredRouter) {
    const { database } = connectDatabase(configuration.databaseUrl);
    const token = workloadToken();
    const verifyIdentity = identityPlatform(configuration.identityProject,
      configuration.identityTenant, token);
    const bucket = process.env.CLIATH_EVIDENCE_BUCKET?.trim();

    configuredRouter = createApiRouter({
      database,
      verifyIdentity,
      applicationOrigin: configuration.applicationOrigin,
      evidenceStorage: bucket && validEvidenceBucket(bucket) ? googleEvidenceStorage(bucket, token) : undefined,
      assessmentReservation: configuredAssessmentReservation(process.env),
      questionReservation: configuredQuestionReservation(process.env),
    });
  }

  return configuredRouter(request);
}

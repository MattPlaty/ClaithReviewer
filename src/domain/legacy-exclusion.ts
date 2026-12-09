import { resolveFinding } from "./finding-rules.ts";

interface LegacyExclusion {
  reviewed: boolean;
  contradiction: boolean;
  essential?: "breached" | "unknown";
}

/** Convert the original T18 exclusion sentinel into an applicability decision. */
export function evaluateLegacyExclusion(legacyExclusion: LegacyExclusion) {
  return resolveFinding({
    applicability: "not applicable",
    exclusionReviewed: legacyExclusion.reviewed,
    localOutcome: "unknown",
    proposedIntegratedOutcome: "unknown",
    requiredOutcomeUnmet: false,
    materialUnknown: false,
    unresolvedContradiction: legacyExclusion.contradiction,
    conditions: legacyExclusion.essential
      ? [
          {
            kind: "minimum",
            applicability: "applicable",
            materiality: "material",
            outcome: legacyExclusion.essential,
          },
        ]
      : [],
  });
}

/** Safe public errors contain no SQL, private content or resource ownership. */
export class ApplicationError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function unavailableResource(): never {
  throw new ApplicationError(404, "resource_unavailable", "This item is unavailable.");
}

export function readableDatabaseError(error: unknown): never {
  if (error instanceof ApplicationError) {
    throw error;
  }

  if (
    error instanceof Error &&
    error.message.includes("Open project allowance exhausted")
  ) {
    throw new ApplicationError(
      409,
      "project_allowance_exhausted",
      "Your open-project allowance has been reached.",
    );
  }

  throw error;
}

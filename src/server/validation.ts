import { ApplicationError } from "./application-error.ts";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Validate model text before it can reach PostgreSQL text or JSONB storage. */
export function isStorageCompatibleText(value: string): boolean {
  return value.isWellFormed() && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value);
}

export function isCalendarDate(value: string): boolean {
  if (!/^(?!0000)[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function requireIdentifier(value: unknown): string {
  if (typeof value !== "string" || !uuidPattern.test(value)) {
    throw new ApplicationError(400, "invalid_identifier", "A valid identifier is required.");
  }

  return value.toLowerCase();
}

export function requireText(
  value: unknown,
  fieldName: string,
  maximumLength: number,
  allowEmpty = false,
): string {
  if (typeof value !== "string") {
    throw new ApplicationError(400, "invalid_input", `${fieldName} must be text.`);
  }

  const normalisedText = value.trim();

  if ((!allowEmpty && !normalisedText) || normalisedText.length > maximumLength) {
    throw new ApplicationError(400, "invalid_input", `${fieldName} has an invalid length.`);
  }

  return normalisedText;
}

export function requireNonnegativeInteger(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 2147483647) {
    throw new ApplicationError(400, "invalid_allowance", "Use a nonnegative whole number.");
  }

  return value;
}

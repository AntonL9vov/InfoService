export type DeepSeekCredentialStatus = {
  present: boolean;
  key_mask: string | null;
  validation_status: "unknown" | "valid" | "invalid" | null;
  last_validated_at: string | null;
};

export const EMPTY_CREDENTIAL_STATUS: DeepSeekCredentialStatus = {
  present: false,
  key_mask: null,
  validation_status: null,
  last_validated_at: null,
};

const STATUS_KEYS = new Set([
  "present",
  "key_mask",
  "validation_status",
  "last_validated_at",
]);
const SAFE_MASK_PATTERN = /^(?:…|[A-Za-z0-9_-]{3}…[A-Za-z0-9_-]{4})$/;
const VALIDATION_STATUSES = new Set(["unknown", "valid", "invalid"]);
const RFC3339_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function safeValidationStatus(value: unknown): DeepSeekCredentialStatus["validation_status"] | undefined {
  if (value === null) return null;
  return typeof value === "string" && VALIDATION_STATUSES.has(value)
    ? value as DeepSeekCredentialStatus["validation_status"]
    : undefined;
}

function safeLastValidatedAt(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string" || value.length > 40 || !RFC3339_PATTERN.test(value)) return undefined;
  return Number.isNaN(Date.parse(value)) ? undefined : value;
}

export function safeCredentialMask(value: unknown): string | null {
  return typeof value === "string" && SAFE_MASK_PATTERN.test(value) ? value : null;
}

export function projectCredentialStatus(value: unknown): DeepSeekCredentialStatus {
  const record = recordOf(value);
  if (!record || typeof record.present !== "boolean") return EMPTY_CREDENTIAL_STATUS;
  if (!record.present) return EMPTY_CREDENTIAL_STATUS;

  const keyMask = safeCredentialMask(record.key_mask);
  const validationStatus = safeValidationStatus(record.validation_status);
  const lastValidatedAt = safeLastValidatedAt(record.last_validated_at);
  if (keyMask === null || validationStatus === undefined || lastValidatedAt === undefined) {
    return EMPTY_CREDENTIAL_STATUS;
  }
  return {
    present: true,
    key_mask: keyMask,
    validation_status: validationStatus,
    last_validated_at: lastValidatedAt,
  };
}

export function exactCredentialStatus(value: unknown): DeepSeekCredentialStatus | null {
  const record = recordOf(value);
  if (!record || Object.keys(record).length !== STATUS_KEYS.size) return null;
  if (!Object.keys(record).every((key) => STATUS_KEYS.has(key))) return null;
  const projected = projectCredentialStatus(record);
  if (record.present === false) {
    return record.key_mask === null
      && record.validation_status === null
      && record.last_validated_at === null
      ? EMPTY_CREDENTIAL_STATUS
      : null;
  }
  return projected.present ? projected : null;
}

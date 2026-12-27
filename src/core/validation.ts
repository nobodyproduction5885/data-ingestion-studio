import { getAtPath, isEmptyValue, normalizeIdentityValue } from "./canonical";
import { DOMAIN_VALIDATORS } from "./domain-validators";
import { scanForSensitiveData } from "./security";
import { RECORD_SCHEMA_IDS, validateSchema } from "./schema-validation";
import type { DataRecord, InfusionProfile, SourceEvidence, ValidationIssue } from "./types";

const EVIDENCE_TIMESTAMP_FIELDS = ["publishedAt", "retrievedAt", "effectiveFrom", "effectiveTo"] as const;

function topLevelFields(record: DataRecord): string[] {
  return Object.keys(record);
}

function hasEvidence(evidence: SourceEvidence[]): boolean {
  return evidence.some((item) => Boolean(item.url || item.sourceRecordId || item.provider || item.title));
}

export function validateRecord(
  record: DataRecord,
  evidence: SourceEvidence[],
  profile: InfusionProfile,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const schemaId = profile.recordSchemaId ?? RECORD_SCHEMA_IDS[profile.id];
  if (schemaId) {
    issues.push(
      ...validateSchema(schemaId, record).map((error) => ({
        code: error.code,
        severity: "error" as const,
        path: error.instancePath,
        message: error.message,
      })),
    );
  }
  const allowed = new Set(profile.allowedFields);
  const forbidden = new Set(profile.forbiddenFields.map((field) => field.toLocaleLowerCase()));

  for (const field of profile.requiredFields) {
    if (isEmptyValue(getAtPath(record, field))) {
      issues.push({
        code: "required_field_missing",
        severity: "error",
        path: `data.${field}`,
        message: `Required field “${field}” is missing or empty.`,
      });
    }
  }

  for (const field of profile.identityFields) {
    const value = getAtPath(record, field);
    if (isEmptyValue(value)) {
      issues.push({
        code: "identity_field_missing",
        severity: "error",
        path: `data.${field}`,
        message: `Identity field “${field}” is required for deterministic deduplication.`,
      });
      continue;
    }

    const normalized = normalizeIdentityValue(value);
    if (!normalized) {
      issues.push({
        code: "identity_field_normalizes_empty",
        severity: "error",
        path: `data.${field}`,
        message: `Identity field “${field}” becomes empty after canonical identity normalization.`,
      });
    } else if (normalized.includes("::")) {
      issues.push({
        code: "identity_field_ambiguous_delimiter",
        severity: "error",
        path: `data.${field}`,
        message: `Identity field “${field}” contains the reserved composite-key delimiter “::”.`,
      });
    }
  }

  for (const field of topLevelFields(record)) {
    if (!allowed.has(field)) {
      issues.push({
        code: "unexpected_field",
        severity: "error",
        path: `data.${field}`,
        message: `Field “${field}” is not permitted by profile ${profile.id}@${profile.version}.`,
      });
    }
    if (forbidden.has(field.toLocaleLowerCase())) {
      issues.push({
        code: "forbidden_field",
        severity: "error",
        path: `data.${field}`,
        message: `Field “${field}” is explicitly forbidden by this profile.`,
      });
    }
  }

  evidence.forEach((item, index) => {
    for (const field of EVIDENCE_TIMESTAMP_FIELDS) {
      const value = item[field];
      if (value !== undefined && (typeof value !== "string" || !Number.isFinite(Date.parse(value)))) {
        issues.push({
          code: "invalid_evidence_timestamp",
          severity: "error",
          path: `evidence[${index}].${field}`,
          message: `Evidence field “${field}” must be a valid date-time string when supplied.`,
        });
      }
    }
  });

  for (const field of profile.evidenceRequiredFields) {
    if (!isEmptyValue(getAtPath(record, field)) && !hasEvidence(evidence)) {
      issues.push({
        code: "evidence_required",
        severity: profile.trustTier === "authoritative" ? "error" : "warning",
        path: `data.${field}`,
        message: `Field “${field}” is potentially volatile and needs source evidence before it should be treated as verified.`,
      });
    }
  }

  issues.push(...scanForSensitiveData(record, "data"));
  issues.push(...scanForSensitiveData(evidence, "evidence"));

  issues.push(...(DOMAIN_VALIDATORS[`${profile.id}@${profile.version}`]?.(record) ?? []));

  return issues;
}

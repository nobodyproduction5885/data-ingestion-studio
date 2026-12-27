import { isEmptyValue, isPlainObject, stableStringify } from "./canonical";
import type {
  DataRecord,
  DecisionStatus,
  InfusionProfile,
  SourceEvidence,
  UsefulnessBreakdown,
  ValidationIssue,
} from "./types";

const genericPhrases = [
  "is important",
  "various habitats",
  "many different",
  "can be useful",
  "plays a role",
  "in today's world",
  "it is worth noting",
];

function populatedFieldCount(record: DataRecord, fields: string[]): number {
  return fields.filter((field) => !isEmptyValue(record[field])).length;
}

function textSpecificity(record: DataRecord): number {
  const strings: string[] = [];
  const visit = (value: unknown): void => {
    if (typeof value === "string") strings.push(value.trim());
    else if (Array.isArray(value)) value.forEach(visit);
    else if (isPlainObject(value)) Object.values(value).forEach(visit);
  };
  visit(record);
  if (strings.length === 0) return 0;
  const substantive = strings.filter((value) => value.length >= 8);
  const average =
    substantive.reduce((sum, value) => sum + Math.min(value.length, 180), 0) / Math.max(substantive.length, 1);
  const genericPenalty = strings.some((value) =>
    genericPhrases.some((phrase) => value.toLocaleLowerCase().includes(phrase)),
  )
    ? 6
    : 0;
  return Math.max(0, Math.min(20, Math.round(average / 9) + Math.min(substantive.length, 6) - genericPenalty));
}

function provenanceScore(evidence: SourceEvidence[]): number {
  if (evidence.length === 0) return 0;
  const detailed = evidence.filter((item) => item.url || item.sourceRecordId || item.provider).length;
  const dated = evidence.filter((item) => item.retrievedAt || item.publishedAt || item.effectiveFrom).length;
  return Math.min(15, 5 + detailed * 4 + dated * 2);
}

export function calculateUsefulness(
  record: DataRecord,
  profile: InfusionProfile,
  status: DecisionStatus,
  evidence: SourceEvidence[],
  issues: ValidationIssue[],
  addedFieldCount: number,
): UsefulnessBreakdown {
  const requiredPresent = populatedFieldCount(record, profile.requiredFields);
  const requiredRatio = requiredPresent / Math.max(profile.requiredFields.length, 1);
  const optionalFields = profile.allowedFields.filter((field) => !profile.requiredFields.includes(field));
  const optionalPresent = populatedFieldCount(record, optionalFields);
  const completeness = Math.min(30, Math.round(requiredRatio * 23 + Math.min(optionalPresent, 7)));

  let novelty = 0;
  if (status === "new") novelty = 30;
  else if (status === "enrich_existing") novelty = Math.min(28, 8 + addedFieldCount * 5);
  else if (status === "probable_duplicate") novelty = 8;
  else if (status === "conflict") novelty = 5;

  const specificity = textSpecificity(record);
  const provenance = provenanceScore(evidence);
  const errorCount = issues.filter((issue) => issue.severity === "error").length;
  const warningCount = issues.filter((issue) => issue.severity === "warning").length;
  const structure = Math.max(0, 5 - errorCount * 4 - warningCount);

  const total = Math.max(0, Math.min(100, completeness + novelty + specificity + provenance + structure));
  return { completeness, novelty, specificity, provenance, structure, total };
}

export function estimatePayloadDensity(record: DataRecord): number {
  const serialized = stableStringify(record);
  return Object.keys(record).length === 0 ? 0 : Math.round(serialized.length / Object.keys(record).length);
}

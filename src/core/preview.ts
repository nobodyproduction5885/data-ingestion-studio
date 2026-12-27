import {
  buildIdentityKey,
  canonicalizeRecord,
  displayNameFor,
  getAtPath,
  isEmptyValue,
  isPlainObject,
  randomId,
  sha256Hex,
  stableStringify,
  valuesEqual,
} from "./canonical";
import { scanForSensitiveData } from "./security";
import { normalizedSimilarity } from "./similarity";
import { calculateUsefulness } from "./usefulness";
import { validateRecord } from "./validation";
import type {
  CandidateDecision,
  CatalogRecord,
  DataRecord,
  DecisionStatus,
  FieldDiff,
  InfusionOperation,
  InfusionPack,
  InfusionProfile,
  PreviewResult,
  PreviewSummary,
  ResolvedInfusionOperation,
  SourceEvidence,
  ValidationIssue,
} from "./types";

const OPERATIONS = new Set<InfusionOperation>(["add", "enrich_missing_fields", "relate", "alias", "classify"]);

function mergeIdentity(data: DataRecord, identity: DataRecord | undefined): DataRecord {
  if (!identity) return data;
  const merged = structuredClone(data);
  for (const [key, value] of Object.entries(identity)) {
    if (isEmptyValue(merged[key])) merged[key] = structuredClone(value);
  }
  return merged;
}

function buildDiffs(existing: DataRecord | undefined, candidate: DataRecord, profile: InfusionProfile): FieldDiff[] {
  if (!existing) {
    return profile.allowedFields
      .filter((field) => !isEmptyValue(getAtPath(candidate, field)))
      .map((field) => ({ field, kind: "add", candidate: getAtPath(candidate, field) }));
  }

  return profile.allowedFields.map((field) => {
    const existingValue = getAtPath(existing, field);
    const candidateValue = getAtPath(candidate, field);
    if (isEmptyValue(candidateValue)) return { field, kind: "candidate_omits", existing: existingValue };
    if (isEmptyValue(existingValue)) return { field, kind: "add", candidate: candidateValue };
    if (valuesEqual(existingValue, candidateValue))
      return { field, kind: "same", existing: existingValue, candidate: candidateValue };
    return { field, kind: "conflict", existing: existingValue, candidate: candidateValue };
  });
}

function summarize(decisions: CandidateDecision[]): PreviewSummary {
  return {
    total: decisions.length,
    new: decisions.filter((item) => item.status === "new").length,
    enrichExisting: decisions.filter((item) => item.status === "enrich_existing").length,
    exactDuplicates: decisions.filter((item) => item.status === "exact_duplicate").length,
    probableDuplicates: decisions.filter((item) => item.status === "probable_duplicate").length,
    conflicts: decisions.filter((item) => item.status === "conflict").length,
    invalid: decisions.filter((item) => item.status === "invalid").length,
    lowValue: decisions.filter((item) => item.status === "low_value").length,
    unsupported: decisions.filter((item) => item.status === "unsupported").length,
    selected: decisions.filter((item) => item.selected).length,
  };
}

function aliasTokens(record: DataRecord, profile: InfusionProfile): Set<string> {
  const tokens = new Set<string>();
  for (const field of profile.aliasFields) {
    const value = getAtPath(record, field);
    const values = Array.isArray(value) ? value : [value];
    for (const item of values) {
      if (typeof item === "string" && item.trim()) tokens.add(item.trim().toLocaleLowerCase());
    }
  }
  const display = displayNameFor(record, profile);
  if (display) tokens.add(display.toLocaleLowerCase());
  return tokens;
}

function bestProbableDuplicate(
  displayName: string,
  candidateData: DataRecord,
  profile: InfusionProfile,
  existing: CatalogRecord[],
): { record: CatalogRecord; similarity: number } | undefined {
  let best: { record: CatalogRecord; similarity: number } | undefined;
  const candidateAliases = aliasTokens(candidateData, profile);
  for (const record of existing) {
    const existingAliases = aliasTokens(record.data, profile);
    const exactAlias = [...candidateAliases].some((alias) => existingAliases.has(alias));
    const similarity = exactAlias ? 1 : normalizedSimilarity(displayName, record.displayName);
    if (!best || similarity > best.similarity) best = { record, similarity };
  }
  return best && best.similarity >= 0.88 ? best : undefined;
}

function unsupportedIssue(message: string, code = "unsupported_pack_target"): ValidationIssue {
  return { code, severity: "error", message };
}

function operationIssue(message: string, code: string): ValidationIssue {
  return { code, severity: "error", message };
}

function resolveOperation(value: unknown): { operation: ResolvedInfusionOperation; invalidValue?: string } {
  if (value === undefined) return { operation: "auto" };
  if (typeof value !== "string" || !OPERATIONS.has(value as InfusionOperation)) {
    return { operation: "auto", invalidValue: typeof value === "string" ? value : String(value) };
  }
  return { operation: value as InfusionOperation };
}

function digestMaterial(
  previewId: string,
  createdAt: string,
  profileId: string,
  profileVersion: string,
  workspaceRevision: number,
  pack: InfusionPack,
  decisions: CandidateDecision[],
): unknown {
  return {
    previewId,
    createdAt,
    profileId,
    profileVersion,
    workspaceRevision,
    pack: {
      kind: pack.kind,
      schemaVersion: pack.schemaVersion,
      target: pack.target,
      source: pack.source,
    },
    decisions: decisions.map((decision) => ({
      candidateId: decision.candidateId,
      recordIndex: decision.recordIndex,
      operation: decision.operation,
      status: decision.status,
      identityKey: decision.identityKey,
      displayName: decision.displayName,
      normalizedData: decision.normalizedData,
      evidence: decision.evidence,
      fingerprint: decision.fingerprint,
      existingRecordId: decision.existingRecordId ?? null,
      existingFingerprint: decision.existingFingerprint ?? null,
      probableDuplicateId: decision.probableDuplicateId ?? null,
      similarity: decision.similarity ?? null,
      diffs: decision.diffs,
      issues: decision.issues,
      usefulness: decision.usefulness,
    })),
  };
}

async function digestFor(
  previewId: string,
  createdAt: string,
  profileId: string,
  profileVersion: string,
  workspaceRevision: number,
  pack: InfusionPack,
  decisions: CandidateDecision[],
): Promise<string> {
  return sha256Hex(
    stableStringify(
      digestMaterial(previewId, createdAt, profileId, profileVersion, workspaceRevision, pack, decisions),
    ),
  );
}

export async function recomputePreviewDigest(preview: PreviewResult): Promise<string> {
  return digestFor(
    preview.id,
    preview.createdAt,
    preview.profileId,
    preview.profileVersion,
    preview.workspaceRevision,
    preview.pack,
    preview.decisions,
  );
}

export async function assertPreviewDigest(preview: PreviewResult): Promise<void> {
  const recomputed = await recomputePreviewDigest(preview);
  if (recomputed !== preview.digest) {
    throw new Error("Preview integrity verification failed. Regenerate the preview before applying records.");
  }
}

export async function buildPreview(
  pack: InfusionPack,
  profile: InfusionProfile,
  existingRecords: CatalogRecord[],
  workspaceRevision: number,
): Promise<PreviewResult> {
  const relevantExisting = existingRecords.filter((record) => record.profileId === profile.id);
  const byIdentity = new Map(relevantExisting.map((record) => [record.identityKey, record]));
  const seenCandidates = new Map<string, CandidateDecision>();
  const decisions: CandidateDecision[] = [];
  const packSourceIssues = scanForSensitiveData(pack.source, "source");
  const packAppSupported = pack.target.app === profile.app;
  const packProfileSupported = pack.target.profile === profile.id && pack.target.profileVersion === profile.version;

  for (let index = 0; index < pack.records.length; index += 1) {
    const sourceRecord = pack.records[index];
    const operationResolution = resolveOperation((sourceRecord as { operation?: unknown }).operation);
    const operation = operationResolution.operation;
    const merged = mergeIdentity(sourceRecord.data, sourceRecord.identity);
    const normalizedData = canonicalizeRecord(merged, profile);
    const evidence = Array.isArray(sourceRecord.evidence)
      ? (sourceRecord.evidence.filter(isPlainObject) as SourceEvidence[])
      : [];
    const identityKey = buildIdentityKey(normalizedData, profile);
    const displayName = displayNameFor(normalizedData, profile);
    const fingerprint = await sha256Hex(stableStringify(normalizedData));
    const candidateId = `candidate_${index + 1}_${fingerprint.slice(0, 12)}`;
    const issues = [...validateRecord(normalizedData, evidence, profile), ...packSourceIssues];
    let status: DecisionStatus = "new";
    let existingRecord: CatalogRecord | undefined;
    let probableDuplicate: CatalogRecord | undefined;
    let similarity: number | undefined;

    if (!packAppSupported) {
      status = "unsupported";
      issues.push(
        unsupportedIssue(
          `Pack targets application “${pack.target.app}”; selected profile belongs to “${profile.app}”.`,
          "unsupported_target_app",
        ),
      );
    } else if (!packProfileSupported) {
      status = "unsupported";
      issues.push(
        unsupportedIssue(
          `Pack targets ${pack.target.profile}@${pack.target.profileVersion}; selected profile is ${profile.id}@${profile.version}.`,
        ),
      );
    } else if (sourceRecord.recordType && sourceRecord.recordType !== profile.recordType) {
      status = "unsupported";
      issues.push(
        unsupportedIssue(
          `Record type “${sourceRecord.recordType}” does not match profile record type “${profile.recordType}”.`,
        ),
      );
    } else if (operationResolution.invalidValue !== undefined) {
      status = "unsupported";
      issues.push(
        unsupportedIssue(
          `Operation “${operationResolution.invalidValue}” is not recognized by Infusion Pack v1.`,
          "invalid_operation",
        ),
      );
    } else if (operation === "relate" || operation === "alias" || operation === "classify") {
      status = "unsupported";
      issues.push(
        unsupportedIssue(
          `Operation “${operation}” requires a target-application adapter and is not implemented by the generic catalog apply path.`,
          "operation_requires_adapter",
        ),
      );
    } else if (issues.some((issue) => issue.severity === "error")) {
      status = "invalid";
    } else {
      const seen = seenCandidates.get(identityKey);
      if (seen) {
        status = seen.fingerprint === fingerprint ? "exact_duplicate" : "conflict";
        issues.push({
          code: seen.fingerprint === fingerprint ? "duplicate_within_pack" : "identity_conflict_within_pack",
          severity: seen.fingerprint === fingerprint ? "info" : "error",
          message:
            seen.fingerprint === fingerprint
              ? `This candidate duplicates record ${seen.recordIndex + 1} in the same pack.`
              : `This candidate reuses the identity of record ${seen.recordIndex + 1} with different data.`,
        });
      } else {
        existingRecord = byIdentity.get(identityKey);
        if (existingRecord) {
          const diffs = buildDiffs(existingRecord.data, normalizedData, profile);
          const additions = diffs.filter((diff) => diff.kind === "add");
          const conflicts = diffs.filter((diff) => diff.kind === "conflict");
          if (existingRecord.fingerprint === fingerprint || (additions.length === 0 && conflicts.length === 0))
            status = "exact_duplicate";
          else if (conflicts.length > 0) status = "conflict";
          else status = "enrich_existing";
        } else {
          const probable = bestProbableDuplicate(displayName, normalizedData, profile, relevantExisting);
          if (probable) {
            probableDuplicate = probable.record;
            similarity = probable.similarity;
            status = "probable_duplicate";
          }
        }
      }
    }

    if (operation === "add" && status === "enrich_existing") {
      status = "conflict";
      issues.push(
        operationIssue(
          "This record requested an add operation, but its canonical identity already exists. Use enrich_missing_fields or resolve it manually.",
          "add_identity_exists",
        ),
      );
    }
    if (operation === "enrich_missing_fields" && status === "new") {
      status = "invalid";
      issues.push(
        operationIssue(
          "This record requested enrich_missing_fields, but no existing canonical identity was found.",
          "enrichment_target_missing",
        ),
      );
    }

    const comparisonRecord =
      existingRecord?.data ?? (seenCandidates.get(identityKey)?.normalizedData as DataRecord | undefined);
    const diffs = buildDiffs(comparisonRecord, normalizedData, profile);
    const addedFieldCount = diffs.filter((diff) => diff.kind === "add").length;
    const usefulness = calculateUsefulness(normalizedData, profile, status, evidence, issues, addedFieldCount);
    if ((status === "new" || status === "enrich_existing") && usefulness.total < profile.minUsefulnessScore) {
      status = "low_value";
      issues.push({
        code: "below_usefulness_threshold",
        severity: "warning",
        message: `Usefulness score ${usefulness.total} is below profile threshold ${profile.minUsefulnessScore}.`,
      });
    }

    const decision: CandidateDecision = {
      candidateId,
      recordIndex: index,
      operation,
      status,
      identityKey,
      displayName,
      normalizedData,
      evidence,
      fingerprint,
      existingRecordId: existingRecord?.id,
      existingFingerprint: existingRecord?.fingerprint,
      probableDuplicateId: probableDuplicate?.id,
      similarity,
      diffs,
      issues,
      usefulness,
      selected: status === "new" || status === "enrich_existing",
    };

    decisions.push(decision);
    if (!seenCandidates.has(identityKey)) seenCandidates.set(identityKey, decision);
  }

  const id = randomId("preview");
  const createdAt = new Date().toISOString();
  const digest = await digestFor(id, createdAt, profile.id, profile.version, workspaceRevision, pack, decisions);
  return {
    id,
    profileId: profile.id,
    profileVersion: profile.version,
    workspaceRevision,
    createdAt,
    pack,
    decisions,
    summary: summarize(decisions),
    digest,
  };
}

export function withDecisionSelection(preview: PreviewResult, candidateId: string, selected: boolean): PreviewResult {
  const decisions = preview.decisions.map((decision) => {
    const applicable = decision.status === "new" || decision.status === "enrich_existing";
    return decision.candidateId === candidateId && applicable ? { ...decision, selected } : decision;
  });
  return { ...preview, decisions, summary: summarize(decisions) };
}

export function selectAllApplicable(preview: PreviewResult, selected: boolean): PreviewResult {
  const decisions = preview.decisions.map((decision) =>
    decision.status === "new" || decision.status === "enrich_existing" ? { ...decision, selected } : decision,
  );
  return { ...preview, decisions, summary: summarize(decisions) };
}

import { buildIdentityKey, canonicalizeRecord, sha256Hex, stableStringify } from "./canonical";
import { freezeJson } from "./immutable";
import { assertPreviewDigest } from "./preview";
import { getProfile } from "./profiles";
import type { PersistedPreviewSnapshot } from "./review-contract";
import { assertReviewSession, selectReviewedCandidates, type ReviewSession } from "./review-session";
import { assertSchema, SCHEMA_IDS } from "./schema-validation";
import { scanForSensitiveData } from "./security";
import type { InfusionPack, InfusionProfile, PackSource } from "./types";

export interface ReviewedHandoff {
  kind: "nw.infusion-reviewed-handoff";
  schemaVersion: "1.0";
  target: InfusionPack["target"];
  recordType: string;
  recordSchemaId: string;
  adapter?: InfusionProfile["adapter"];
  source: PackSource;
  previewId: string;
  previewDigest: string;
  studioWorkspaceRevision: number;
  sessionRevision: number;
  reviewedAt: string;
  selectedCandidateIds: string[];
  selectedStudioIdentityKeys: string[];
  selectedFingerprints: string[];
  selectedPack: InfusionPack;
  handoffDigest: string;
}

export async function buildReviewedHandoff(
  inputSnapshot: PersistedPreviewSnapshot,
  inputSession: ReviewSession,
): Promise<ReviewedHandoff> {
  // Snapshot inputs synchronously; even pure helper callers cannot race the crypto awaits.
  const snapshot = structuredClone(inputSnapshot);
  const session = structuredClone(inputSession);
  assertReviewSession(snapshot, session);
  await assertPreviewDigest(snapshot.preview);
  const preview = snapshot.preview;
  const profile = getProfile(preview.profileId, preview.profileVersion);
  if (
    preview.pack.target.app !== profile.app ||
    preview.pack.target.profile !== profile.id ||
    preview.pack.target.profileVersion !== profile.version
  )
    throw new Error("handoff_binding_mismatch");
  const decisions = selectReviewedCandidates(snapshot, session.selectedCandidateIds, true);
  const selectedPack: InfusionPack = {
    kind: "nw.infusion-pack",
    schemaVersion: "1.0",
    target: structuredClone(preview.pack.target),
    source: structuredClone(preview.pack.source),
    records: decisions.map((decision) => {
      const operation = decision.status === "new" ? "add" : "enrich_missing_fields";
      if (decision.operation !== "auto" && decision.operation !== operation)
        throw new Error("handoff_operation_mismatch");
      return { recordType: profile.recordType, operation, data: decision.normalizedData, evidence: decision.evidence };
    }),
  };
  const material: Omit<ReviewedHandoff, "handoffDigest"> = {
    kind: "nw.infusion-reviewed-handoff",
    schemaVersion: "1.0",
    target: structuredClone(preview.pack.target),
    recordType: profile.recordType,
    recordSchemaId: profile.recordSchemaId,
    ...(profile.adapter ? { adapter: structuredClone(profile.adapter) } : {}),
    source: structuredClone(preview.pack.source),
    previewId: preview.id,
    previewDigest: snapshot.digest,
    studioWorkspaceRevision: preview.workspaceRevision,
    sessionRevision: session.sessionRevision,
    reviewedAt: session.updatedAt,
    selectedCandidateIds: decisions.map((decision) => decision.candidateId),
    selectedStudioIdentityKeys: decisions.map((decision) => decision.identityKey),
    selectedFingerprints: decisions.map((decision) => decision.fingerprint),
    selectedPack,
  };
  const handoff: ReviewedHandoff = { ...material, handoffDigest: await sha256Hex(stableStringify(material)) };
  await assertReviewedHandoffDigest(handoff);
  return freezeJson(handoff);
}

export async function assertReviewedHandoffDigest(input: ReviewedHandoff): Promise<void> {
  assertSchema(SCHEMA_IDS.reviewedHandoff, input);
  const handoff = structuredClone(input);
  const { handoffDigest, ...material } = handoff;
  const profile = getProfile(handoff.target.profile, handoff.target.profileVersion);
  const pack = handoff.selectedPack;
  if (
    handoff.target.app !== profile.app ||
    handoff.recordType !== profile.recordType ||
    handoff.recordSchemaId !== profile.recordSchemaId ||
    stableStringify(handoff.adapter) !== stableStringify(profile.adapter) ||
    stableStringify(pack.target) !== stableStringify(handoff.target) ||
    stableStringify(pack.source) !== stableStringify(handoff.source) ||
    [handoff.selectedCandidateIds, handoff.selectedStudioIdentityKeys, handoff.selectedFingerprints].some(
      (values) => values.length !== pack.records.length,
    ) ||
    scanForSensitiveData(handoff.source, "source").length
  )
    throw new Error("handoff_binding_mismatch");
  for (const [index, record] of pack.records.entries()) {
    assertSchema(profile.recordSchemaId, record.data);
    const canonical = canonicalizeRecord(record.data, profile);
    if (
      record.recordType !== profile.recordType ||
      stableStringify(canonical) !== stableStringify(record.data) ||
      buildIdentityKey(canonical, profile) !== handoff.selectedStudioIdentityKeys[index] ||
      (await sha256Hex(stableStringify(canonical))) !== handoff.selectedFingerprints[index] ||
      scanForSensitiveData(record.data).length ||
      scanForSensitiveData(record.evidence, "evidence").length
    )
      throw new Error("handoff_candidate_mismatch");
  }
  if (handoffDigest !== (await sha256Hex(stableStringify(material)))) throw new Error("handoff_digest_mismatch");
}

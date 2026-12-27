import {
  buildIdentityKey,
  canonicalizeRecord,
  displayNameFor,
  mergeMissingFields,
  sha256Hex,
  stableStringify,
} from "./canonical";
import { catalogVerificationAfterCandidateImport } from "./trust";
import type { CatalogRecord, DataRecord, InfusionProfile, SourceEvidence, VerificationLevel } from "./types";

function combineEvidence(existing: SourceEvidence[], candidate: SourceEvidence[]): SourceEvidence[] {
  const unique = new Map<string, SourceEvidence>();
  for (const item of [...existing, ...candidate]) unique.set(stableStringify(item), item);
  return [...unique.values()];
}

export async function prepareMissingFieldEnrichment(
  before: CatalogRecord,
  candidateData: DataRecord,
  candidateEvidence: SourceEvidence[],
  profile: InfusionProfile,
  options: {
    batchId: string;
    timestamp: string;
    sourceClaim?: VerificationLevel;
  },
): Promise<CatalogRecord> {
  if (
    before.profileId !== profile.id ||
    before.profileVersion !== profile.version ||
    before.recordType !== profile.recordType
  ) {
    throw new Error(`Record ${before.id} does not belong to ${profile.id}@${profile.version}.`);
  }

  const mergedData = canonicalizeRecord(mergeMissingFields(before.data, candidateData), profile);
  const identityKey = buildIdentityKey(mergedData, profile);
  if (identityKey !== before.identityKey) {
    throw new Error(`Missing-field enrichment changed the canonical identity of ${before.displayName}.`);
  }

  return {
    ...before,
    identityKey,
    displayName: displayNameFor(mergedData, profile),
    data: mergedData,
    evidence: combineEvidence(before.evidence, candidateEvidence),
    fingerprint: await sha256Hex(stableStringify(mergedData)),
    verification: catalogVerificationAfterCandidateImport({
      current: before.verification,
      sourceClaim: options.sourceClaim,
    }),
    updatedAt: options.timestamp,
    batchId: options.batchId,
    sample: before.sample,
  };
}

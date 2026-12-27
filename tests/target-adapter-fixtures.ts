import { buildIdentityKey, sha256Hex, stableStringify } from "../src/core/canonical";
import { getProfile } from "../src/core/profiles";
import type { MemoryAdapterOptions, MemorySeed } from "../src/core/in-memory-target-adapter";
import type {
  AdapterResult,
  ReviewedTargetApplyRequest,
  ReviewedTargetItem,
  TargetAdapter,
} from "../src/core/target-adapter";
import type { DataRecord } from "../src/core/types";

export const PROMPT_PROFILE = getProfile("prompt-vault-prompt", "1.0");
export const PROMPT_DATA: DataRecord = {
  namespace: "software-delivery",
  slug: "release-readiness",
  title: "Release readiness",
  body: "Review the supplied project evidence and identify missing release checks.",
};
export const TARGET_UUID = "b024d899-19a8-4b8a-8aa9-d83f36bac040";
export const promptSeed = (change: Partial<MemorySeed> = {}): MemorySeed => ({
  targetRecordId: TARGET_UUID,
  targetVersionToken: "target-version:42",
  data: structuredClone(PROMPT_DATA),
  verification: "reviewed",
  targetIdentity: { scheme: "slug", value: "release-readiness" },
  ...change,
});
export async function reviewedItem(
  data: DataRecord = PROMPT_DATA,
  change: Partial<ReviewedTargetItem> = {},
): Promise<ReviewedTargetItem> {
  return {
    candidateId: `candidate-${String(data.slug)}`,
    studioIdentityKey: buildIdentityKey(data, PROMPT_PROFILE),
    candidateFingerprint: await sha256Hex(stableStringify(data)),
    reviewedData: structuredClone(data),
    reviewedEvidence: [],
    operation: "add",
    ...change,
  } as ReviewedTargetItem;
}
export async function reviewedRequest(
  adapter: TargetAdapter,
  items?: ReviewedTargetItem[],
  change: Partial<ReviewedTargetApplyRequest> = {},
): Promise<ReviewedTargetApplyRequest> {
  const { contractVersion, adapterId, adapterVersion, targetApp } = adapter.describe();
  return {
    contractVersion,
    adapterId,
    adapterVersion,
    targetApp,
    profileId: PROMPT_PROFILE.id,
    profileVersion: PROMPT_PROFILE.version,
    requestId: "review:release-readiness",
    previewDigest: await sha256Hex("stored-studio-preview:release-readiness"),
    expectedTargetRevision: adapter.revision(),
    source: { kind: "llm", verification: "official" },
    items: items ?? [await reviewedItem()],
    ...change,
  };
}
export function manifestRequest(adapter: TargetAdapter, limit = 2, cursor?: string) {
  const { contractVersion, adapterId, adapterVersion, targetApp } = adapter.describe();
  return {
    contractVersion,
    adapterId,
    adapterVersion,
    targetApp,
    profileId: PROMPT_PROFILE.id,
    profileVersion: PROMPT_PROFILE.version,
    limit,
    ...(cursor !== undefined ? { cursor } : {}),
  };
}
export function accepted<T>(result: AdapterResult<T>): T {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

/** A future target can run the same scenarios by supplying its fixture lifecycle
 * and an independent state observation. These are testing controls, not wire APIs. */
export interface ConformanceDriver {
  adapter: TargetAdapter;
  snapshot(): string | Promise<string>;
  advanceVersion(targetRecordId: string): void | Promise<void>;
}
export type ConformanceFactory = (options?: Partial<MemoryAdapterOptions>) => Promise<ConformanceDriver>;

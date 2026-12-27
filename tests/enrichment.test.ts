import { describe, expect, it } from "vitest";
import {
  buildIdentityKey,
  canonicalizeRecord,
  displayNameFor,
  sha256Hex,
  stableStringify,
} from "../src/core/canonical";
import { prepareMissingFieldEnrichment } from "../src/core/enrichment";
import type { CatalogRecord, DataRecord, InfusionProfile } from "../src/core/types";

const PROFILE: InfusionProfile = {
  id: "optional-display-test",
  version: "1.0",
  name: "Optional Display Test",
  app: "test-app",
  recordType: "test-record",
  description: "Exercises derived catalog fields during missing-field enrichment.",
  trustTier: "creative",
  identityFields: ["id"],
  aliasFields: ["title"],
  displayField: "title",
  requiredFields: ["id"],
  allowedFields: ["id", "title", "tags"],
  forbiddenFields: [],
  protectedFields: ["id"],
  volatileFields: [],
  evidenceRequiredFields: [],
  unorderedArrayFields: ["tags"],
  minUsefulnessScore: 0,
  promptInstructions: [],
  exampleRecord: { id: "example", title: "Example" },
  fieldDescriptions: {},
};

async function catalogRecord(data: DataRecord): Promise<CatalogRecord> {
  const normalized = canonicalizeRecord(data, PROFILE);
  return {
    id: "record-1",
    profileId: PROFILE.id,
    profileVersion: PROFILE.version,
    recordType: PROFILE.recordType,
    identityKey: buildIdentityKey(normalized, PROFILE),
    displayName: displayNameFor(normalized, PROFILE),
    data: normalized,
    evidence: [{ provider: "Existing source" }],
    fingerprint: await sha256Hex(stableStringify(normalized)),
    verification: "reviewed",
    createdAt: "2026-08-16T00:00:00.000Z",
    updatedAt: "2026-08-16T00:00:00.000Z",
  };
}

describe("missing-field enrichment preparation", () => {
  it("recomputes display name and fingerprint while preserving identity and verification", async () => {
    const before = await catalogRecord({ id: "ABC" });
    const after = await prepareMissingFieldEnrichment(
      before,
      { id: "ABC", title: "Resolved title", tags: ["two", "one"] },
      [{ provider: "Existing source" }, { provider: "Candidate source" }],
      PROFILE,
      {
        batchId: "batch-1",
        timestamp: "2026-08-17T00:00:00.000Z",
        sourceClaim: "official",
      },
    );

    expect(after.identityKey).toBe(before.identityKey);
    expect(after.displayName).toBe("Resolved title");
    expect(after.data.tags).toEqual(["one", "two"]);
    expect(after.fingerprint).not.toBe(before.fingerprint);
    expect(after.verification).toBe("reviewed");
    expect(after.evidence).toHaveLength(2);
    expect(after.batchId).toBe("batch-1");
  });

  it("rejects any enrichment that would repair or alter canonical identity", async () => {
    const malformed = await catalogRecord({ id: "ABC" });
    malformed.data = {};

    await expect(
      prepareMissingFieldEnrichment(malformed, { id: "different", title: "Different" }, [], PROFILE, {
        batchId: "batch-2",
        timestamp: "2026-08-17T00:00:00.000Z",
      }),
    ).rejects.toThrow(/changed the canonical identity/i);
  });
});

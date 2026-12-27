import { describe, expect, it } from "vitest";
import { parseInput } from "../src/core/parser";
import { getProfile } from "../src/core/profiles";

function canonicalPack(): Record<string, unknown> {
  const profile = getProfile("ontology-term");
  return {
    kind: "nw.infusion-pack",
    schemaVersion: "1.0",
    target: { app: profile.app, profile: profile.id, profileVersion: profile.version },
    source: {
      kind: "llm",
      generator: "contract-test",
      generatedAt: "2026-08-17T00:00:00Z",
      verification: "unverified",
    },
    records: [
      {
        recordType: profile.recordType,
        data: {
          namespace: "finance",
          term: "liquidity",
          definition: "Capacity to meet near-term obligations.",
        },
        evidence: [{ provider: "Contract test" }],
      },
    ],
  };
}

describe("canonical Infusion Pack runtime contract", () => {
  it("preserves a valid canonical pack", () => {
    const profile = getProfile("ontology-term");
    const pack = canonicalPack();
    expect(parseInput(JSON.stringify(pack), profile, "json").pack).toEqual(pack);
  });

  it("rejects unsupported envelope versions instead of wrapping them as raw data", () => {
    const profile = getProfile("ontology-term");
    const pack = canonicalPack();
    pack.schemaVersion = "2.0";
    expect(() => parseInput(JSON.stringify(pack), profile, "json")).toThrow(/schema version/i);
  });

  it("rejects malformed canonical records and evidence before preview", () => {
    const profile = getProfile("ontology-term");
    const malformedData = canonicalPack();
    malformedData.records = [{ data: "not-an-object" }];
    expect(() => parseInput(JSON.stringify(malformedData), profile, "json")).toThrow(
      /schema_type at \/records\/0\/data/i,
    );

    const malformedEvidence = canonicalPack();
    malformedEvidence.records = [{ data: { namespace: "finance", term: "liquidity" }, evidence: [{ note: 42 }] }];
    expect(() => parseInput(JSON.stringify(malformedEvidence), profile, "json")).toThrow(
      /schema_type at \/records\/0\/evidence\/0\/note/i,
    );
  });

  it("rejects an unknown operation at the canonical schema boundary", () => {
    const profile = getProfile("ontology-term");
    const pack = canonicalPack();
    const records = pack.records as Array<Record<string, unknown>>;
    records[0].operation = "delete";

    expect(() => parseInput(JSON.stringify(pack), profile, "json")).toThrow(/schema_enum at \/records\/0\/operation/);
  });
});

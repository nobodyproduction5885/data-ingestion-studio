import { describe, expect, it } from "vitest";
import { canonicalizeRecord } from "../src/core/canonical";
import { parseInput } from "../src/core/parser";
import { buildPreview } from "../src/core/preview";
import { getProfile } from "../src/core/profiles";
import { validateRecord } from "../src/core/validation";

describe("foundation correction contracts", () => {
  it("preserves multiline reusable content while retaining single-line normalization", () => {
    const profile = getProfile("prompt-vault-prompt");
    const normalized = canonicalizeRecord(
      {
        namespace: "  examples  ",
        slug: "  multiline-prompt  ",
        title: "  Multiline   prompt  ",
        body: "Explain this example:\r\n\r\nif ready:\r\n    run()\r\n",
      },
      profile,
    );

    expect(normalized.namespace).toBe("examples");
    expect(normalized.slug).toBe("multiline-prompt");
    expect(normalized.title).toBe("Multiline prompt");
    expect(normalized.body).toBe("Explain this example:\n\nif ready:\n    run()\n");
  });

  it("rejects identity values that can collide with the composite-key delimiter", () => {
    const profile = getProfile("prompt-vault-prompt");
    const issues = validateRecord(
      {
        namespace: "alpha::beta",
        slug: "gamma",
        title: "Ambiguous identity",
        body: "This prompt body is long enough to pass the prompt plausibility check.",
      },
      [],
      profile,
    );

    expect(issues.some((issue) => issue.code === "identity_field_ambiguous_delimiter")).toBe(true);
  });

  it("rejects malformed evidence timestamps during import-side validation", () => {
    const profile = getProfile("prompt-vault-prompt");
    const issues = validateRecord(
      {
        namespace: "examples",
        slug: "bad-evidence-date",
        title: "Bad evidence date",
        body: "This prompt body is long enough to pass the prompt plausibility check.",
      },
      [{ provider: "Fixture", retrievedAt: "not-a-date" }],
      profile,
    );

    expect(issues.some((issue) => issue.code === "invalid_evidence_timestamp")).toBe(true);
  });

  it("keeps ambiguous identities non-applicable and rejects invalid evidence before preview", async () => {
    const profile = getProfile("prompt-vault-prompt");
    const parsed = parseInput(
      JSON.stringify({
        kind: "nw.infusion-pack",
        schemaVersion: "1.0",
        target: { app: profile.app, profile: profile.id, profileVersion: profile.version },
        source: { kind: "manual", verification: "unverified" },
        records: [
          {
            recordType: profile.recordType,
            data: {
              namespace: "alpha::beta",
              slug: "gamma",
              title: "Ambiguous identity",
              body: "This prompt body is long enough to pass the prompt plausibility check.",
            },
            evidence: [],
          },
          {
            recordType: profile.recordType,
            data: {
              namespace: "examples",
              slug: "bad-evidence-date",
              title: "Bad evidence date",
              body: "This prompt body is long enough to pass the prompt plausibility check.",
            },
            evidence: [{ provider: "Fixture", retrievedAt: "2026-09-01T00:00:00Z" }],
          },
        ],
      }),
      profile,
      "json",
    );
    const preview = await buildPreview(parsed.pack, profile, [], 0);

    expect(preview.decisions).toHaveLength(2);
    expect(preview.decisions[0].status).toBe("invalid");
    expect(preview.decisions[0].selected).toBe(false);
    parsed.pack.records[1].evidence![0].retrievedAt = "not-a-date";
    expect(() => parseInput(JSON.stringify(parsed.pack), profile, "json")).toThrow(/schema_format.*retrievedAt/);
  });
});

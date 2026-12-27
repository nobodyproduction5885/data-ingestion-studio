import { describe, expect, it } from "vitest";
import {
  buildIdentityKey,
  canonicalizeRecord,
  displayNameFor,
  sha256Hex,
  stableStringify,
} from "../src/core/canonical";
import { validateWorkspaceBackup } from "../src/core/backup";
import { parseInput } from "../src/core/parser";
import { buildLlmRequest, buildProfileContract } from "../src/core/prompt";
import { getProfile } from "../src/core/profiles";
import { levenshteinDistance, normalizedSimilarity } from "../src/core/similarity";
import type {
  CatalogRecord,
  DataRecord,
  ImportBatch,
  InfusionProfile,
  VerificationLevel,
  WorkspaceExport,
} from "../src/core/types";
import { validateRecord } from "../src/core/validation";

const BASE_TIME = "2026-08-15T00:00:00Z";
const APPLY_TIME = "2026-08-16T00:00:00Z";

const bobcat: DataRecord = {
  scientificName: "Lynx rufus",
  commonName: "Bobcat",
  alternateNames: ["Red lynx"],
  taxonomicClass: "Mammalia",
  taxonomicOrder: "Carnivora",
  taxonomicFamily: "Felidae",
  habitatTags: ["woodland"],
  description: "A medium-sized native felid found across multiple Texas habitats.",
};

async function makeCatalogRecord(
  profileId: string,
  data: DataRecord,
  options: {
    id?: string;
    batchId?: string;
    createdAt?: string;
    updatedAt?: string;
    verification?: VerificationLevel;
  } = {},
): Promise<CatalogRecord> {
  const profile = getProfile(profileId);
  const normalized = canonicalizeRecord(data, profile);
  return {
    id: options.id ?? `record-${profileId}`,
    profileId,
    profileVersion: profile.version,
    recordType: profile.recordType,
    identityKey: buildIdentityKey(normalized, profile),
    displayName: displayNameFor(normalized, profile),
    data: normalized,
    evidence: [],
    fingerprint: await sha256Hex(stableStringify(normalized)),
    verification: options.verification ?? "reviewed",
    createdAt: options.createdAt ?? BASE_TIME,
    updatedAt: options.updatedAt ?? options.createdAt ?? BASE_TIME,
    batchId: options.batchId,
  };
}

function workspaceBackup(catalog: CatalogRecord[], batches: ImportBatch[] = [], revision = 0): WorkspaceExport {
  return {
    kind: "nw.infusion-workspace-backup",
    schemaVersion: "1.0",
    exportedAt: "2026-08-17T00:00:00Z",
    meta: {
      key: "workspace",
      revision,
      createdAt: BASE_TIME,
      updatedAt: "2026-08-17T00:00:00Z",
      seeded: true,
    },
    catalog,
    batches,
  };
}

describe("provider-neutral LLM request generation", () => {
  it("includes the selected profile contract and a bounded matching identity manifest", async () => {
    const profile = getProfile("prompt-vault-prompt");
    const matching = await makeCatalogRecord(profile.id, {
      namespace: "data-infusion",
      slug: "source-aware-pack",
      title: "Source-aware pack",
      body: "Generate source-aware candidate records using the supplied contract.",
    });
    const unrelated = await makeCatalogRecord("texas-species-reference", bobcat);

    const request = buildLlmRequest(profile, [matching, unrelated], {
      maxRecords: 3,
      manifestLimit: 1,
    });

    expect(request).toContain("Create an LLM Data Infusion Pack for profile prompt-vault-prompt@1.0");
    expect(request).toContain("Generate no more than 3 records");
    expect(request).toContain("- body (required)");
    expect(request).toContain("data-infusion::source-aware-pack");
    expect(request).not.toContain(unrelated.identityKey);
    expect(request).toContain("Use null or omit a field instead of guessing");
  });

  it("emits a deterministic compact profile contract", () => {
    const profile = getProfile("knowledge-article");
    const contract = JSON.parse(buildProfileContract(profile)) as Record<string, unknown>;
    expect(contract.id).toBe(profile.id);
    expect(contract.identityFields).toEqual(profile.identityFields);
    expect(contract.allowedFields).toEqual(profile.allowedFields);
    expect(contract).not.toHaveProperty("exampleRecord");
  });
});

describe("string similarity", () => {
  it("computes exact and edit distances", () => {
    expect(levenshteinDistance("same", "same")).toBe(0);
    expect(levenshteinDistance("", "abc")).toBe(3);
    expect(levenshteinDistance("abc", "")).toBe(3);
    expect(levenshteinDistance("kitten", "sitting")).toBe(3);
  });

  it("normalizes identity punctuation and handles empty strings", () => {
    expect(normalizedSimilarity("Net Working Capital", "net-working-capital")).toBe(1);
    expect(normalizedSimilarity("", "")).toBe(1);
    expect(normalizedSimilarity("liquidity", "astronomy")).toBeLessThan(0.5);
  });
});

describe("additional parser formats and limits", () => {
  it("parses YAML and Markdown tables", () => {
    const profile = getProfile("prompt-vault-prompt");
    const yaml = parseInput(
      [
        "namespace: examples",
        "slug: yaml-prompt",
        "title: YAML prompt",
        "body: A sufficiently detailed prompt body parsed from YAML.",
      ].join("\n"),
      profile,
      "yaml",
    );
    expect(yaml.pack.records[0].data.slug).toBe("yaml-prompt");

    const markdown = parseInput(
      [
        "| namespace | slug | title | body |",
        "| --- | --- | --- | --- |",
        "| examples | markdown-prompt | Markdown prompt | A sufficiently detailed prompt body parsed from Markdown. |",
      ].join("\n"),
      profile,
      "markdown",
    );
    expect(markdown.pack.records[0].data.title).toBe("Markdown prompt");
  });

  it("parses quoted CSV values and reports an invalid JSONL line", () => {
    const profile = getProfile("prompt-vault-prompt");
    const csv = parseInput(
      'namespace,slug,title,body\nexamples,csv-prompt,"Prompt, with comma","A sufficiently detailed CSV prompt body."',
      profile,
      "csv",
    );
    expect(csv.pack.records[0].data.title).toBe("Prompt, with comma");

    expect(() =>
      parseInput(
        '{"namespace":"examples","slug":"one","title":"One","body":"A sufficiently detailed body."}\n{invalid}',
        profile,
        "jsonl",
      ),
    ).toThrow(/JSONL line 2 is invalid/);
  });

  it("supports plain lines for a one-field profile and rejects excessive nesting", () => {
    const source = getProfile("ontology-term");
    const oneFieldProfile: InfusionProfile = {
      ...source,
      id: "plain-term-fixture",
      name: "Plain term fixture",
      identityFields: ["term"],
      aliasFields: [],
      displayField: "term",
      requiredFields: ["term"],
      allowedFields: ["term"],
      forbiddenFields: [],
      protectedFields: ["term"],
      volatileFields: [],
      evidenceRequiredFields: [],
      unorderedArrayFields: [],
      exampleRecord: { term: "liquidity" },
      fieldDescriptions: { term: "Term" },
    };
    const plain = parseInput("liquidity\nsolvency", oneFieldProfile, "plain");
    expect(plain.pack.records.map((record) => record.data.term)).toEqual(["liquidity", "solvency"]);
    expect(plain.warnings[0]).toMatch(/mapped/);

    let nested: unknown = "value";
    for (let index = 0; index < 34; index += 1) nested = { next: nested };
    expect(() => parseInput(JSON.stringify(nested), source, "json")).toThrow(/maximum nesting depth/);
  });
});

describe("profile-specific validation", () => {
  it("requires evidence for volatile species fields and flags unusual scientific names", () => {
    const profile = getProfile("texas-species-reference");
    const issues = validateRecord(
      {
        scientificName: "bobcat",
        commonName: "Bobcat",
        legalStatus: "Protected",
      },
      [],
      profile,
    );
    expect(issues.some((issue) => issue.code === "evidence_required")).toBe(true);
    expect(issues.some((issue) => issue.code === "scientific_name_shape")).toBe(true);
  });

  it("applies prompt and assessment plausibility checks", () => {
    const promptIssues = validateRecord(
      { namespace: "x", slug: "short", title: "Short", body: "Too short" },
      [],
      getProfile("prompt-vault-prompt"),
    );
    expect(promptIssues.some((issue) => issue.code === "prompt_too_short")).toBe(true);

    const assessmentIssues = validateRecord(
      {
        packId: "fixture",
        questionId: "q1",
        prompt: "The project has a clear purpose.",
        primaryMeasureId: "purpose",
        truePoints: "2",
        falsePoints: -2,
        contributionRationale: "Purpose clarity supports review.",
      },
      [],
      getProfile("true-false-assessment-question"),
    );
    expect(assessmentIssues.some((issue) => issue.code === "points_not_numeric")).toBe(true);
  });

  it("validates planner internals and ontology relationship shapes", () => {
    const plannerIssues = validateRecord(
      {
        namespace: "fixture",
        templateId: "bad-template",
        title: "Bad template",
        buckets: [],
        tasks: [{ id: "duplicate", title: "One" }, { id: "duplicate", title: "Two" }, { title: "Missing id" }],
      },
      [],
      getProfile("planner-template"),
    );
    expect(plannerIssues.some((issue) => issue.code === "buckets_required")).toBe(true);
    expect(plannerIssues.some((issue) => issue.code === "duplicate_task_id")).toBe(true);
    expect(plannerIssues.some((issue) => issue.code === "task_shape")).toBe(true);

    const relationshipIssues = validateRecord(
      {
        namespace: "finance",
        term: "liquidity",
        definition: "Capacity to meet near-term obligations.",
        relationships: [{ type: "related_to" }],
      },
      [],
      getProfile("ontology-term"),
    );
    expect(relationshipIssues.some((issue) => issue.code === "relationship_shape")).toBe(true);
  });
});

describe("batch-aware workspace backup validation", () => {
  it("accepts a canonical enrichment batch with consistent audit linkage", async () => {
    const before = await makeCatalogRecord(
      "texas-species-reference",
      { ...bobcat, texasRegions: undefined },
      { id: "species-1" },
    );
    const after = await makeCatalogRecord(
      "texas-species-reference",
      { ...bobcat, texasRegions: ["Piney Woods"] },
      {
        id: "species-1",
        batchId: "batch-1",
        createdAt: BASE_TIME,
        updatedAt: APPLY_TIME,
      },
    );
    const batch: ImportBatch = {
      id: "batch-1",
      previewDigest: "a".repeat(64),
      profileId: after.profileId,
      profileVersion: after.profileVersion,
      source: { kind: "manual", generatedAt: BASE_TIME, verification: "reviewed" },
      createdAt: BASE_TIME,
      appliedAt: APPLY_TIME,
      workspaceRevisionBefore: 0,
      workspaceRevisionAfter: 1,
      operations: [{ kind: "update", recordId: after.id, before, after }],
      addedCount: 0,
      enrichedCount: 1,
      skippedCount: 0,
    };

    const validated = await validateWorkspaceBackup(workspaceBackup([after], [batch], 1));
    expect(validated.batches[0].operations[0].kind).toBe("update");
    expect(validated.catalog[0].batchId).toBe(batch.id);
  });

  it("rejects duplicate mutations and reused revision events", async () => {
    const record = await makeCatalogRecord("texas-species-reference", bobcat, {
      id: "species-1",
      batchId: "batch-1",
      createdAt: APPLY_TIME,
      updatedAt: APPLY_TIME,
    });
    const first: ImportBatch = {
      id: "batch-1",
      previewDigest: "b".repeat(64),
      profileId: record.profileId,
      profileVersion: record.profileVersion,
      source: { kind: "manual", verification: "reviewed" },
      createdAt: BASE_TIME,
      appliedAt: APPLY_TIME,
      workspaceRevisionBefore: 0,
      workspaceRevisionAfter: 1,
      operations: [
        { kind: "add", recordId: record.id },
        { kind: "add", recordId: record.id },
      ],
      addedCount: 2,
      enrichedCount: 0,
      skippedCount: 0,
    };
    await expect(validateWorkspaceBackup(workspaceBackup([record], [first], 1))).rejects.toThrow(
      /mutated more than once/i,
    );

    const secondRecord = await makeCatalogRecord(
      "ontology-term",
      {
        namespace: "finance",
        term: "liquidity",
        definition: "Capacity to meet near-term obligations.",
      },
      {
        id: "term-1",
        batchId: "batch-2",
        createdAt: APPLY_TIME,
        updatedAt: APPLY_TIME,
      },
    );
    const second: ImportBatch = {
      ...first,
      id: "batch-2",
      previewDigest: "c".repeat(64),
      profileId: secondRecord.profileId,
      profileVersion: secondRecord.profileVersion,
      operations: [{ kind: "add", recordId: secondRecord.id }],
      addedCount: 1,
    };
    const validFirst = { ...first, operations: [{ kind: "add" as const, recordId: record.id }], addedCount: 1 };
    await expect(
      validateWorkspaceBackup(workspaceBackup([record, secondRecord], [validFirst, second], 1)),
    ).rejects.toThrow(/revision 1 is reused/i);
  });

  it("rejects unknown backup fields before accepting nested content", async () => {
    const record = await makeCatalogRecord("texas-species-reference", bobcat);
    const backup = workspaceBackup([record]) as WorkspaceExport & { unexpected?: string };
    backup.unexpected = "not allowed";
    await expect(validateWorkspaceBackup(backup)).rejects.toThrow(/unexpected field/i);
  });
});

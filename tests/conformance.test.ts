import { describe, expect, it, vi } from "vitest";
import { golden } from "./conformance-fixtures";
import { buildIdentityKey, canonicalizeRecord, sha256Hex, stableStringify } from "../src/core/canonical";
import { BUILTIN_PROFILES, getProfile } from "../src/core/profiles";
import { buildPreview } from "../src/core/preview";
import { parseInput } from "../src/core/parser";
import { validateRecord } from "../src/core/validation";
import { validateWorkspaceBackup } from "../src/core/backup";
import {
  ACTIVE_SCHEMA_IDS,
  assertLocalSchemaReferences,
  assertSchema,
  MAX_SCHEMA_ERRORS,
  MAX_SCHEMA_MESSAGE_LENGTH,
  MAX_SCHEMA_PATH_LENGTH,
  RECORD_SCHEMA_IDS,
  SCHEMA_IDS,
  TARGET_SCHEMA_IDS,
  SchemaValidationError,
  validateSchema,
} from "../src/core/schema-validation";
import type { DataRecord, InfusionPack } from "../src/core/types";

describe("shared conformance v1", () => {
  it.each(golden.schemas)("schema: $id", (fixture) => {
    const before = JSON.stringify(fixture.input);
    const errors = validateSchema(fixture.schemaId!, fixture.input);
    expect(errors.length === 0).toBe(fixture.expected.valid);
    if (!fixture.expected.valid) {
      expect(errors[0]).toMatchObject({
        code: fixture.expected.code,
        instancePath: fixture.expected.path,
        schemaId: fixture.schemaId,
      });
    }
    expect(errors.length).toBeLessThanOrEqual(fixture.expected.maxErrors ?? MAX_SCHEMA_ERRORS);
    expect(JSON.stringify(fixture.input)).toBe(before);
  });
  it.each(golden.canonical)("canonical: $id", async (fixture) => {
    const profile = {
      ...getProfile(fixture.profileId!),
      ...(fixture.unorderedPaths ? { unorderedArrayFields: fixture.unorderedPaths } : {}),
    };
    const result = canonicalizeRecord(fixture.input as DataRecord, profile);
    expect(result).toEqual(fixture.expected.canonical);
    expect(stableStringify(result)).toBe(fixture.expected.canonicalJson);
    expect(buildIdentityKey(result, profile)).toBe(fixture.expected.identityKey);
    expect(await sha256Hex(stableStringify(result))).toBe(fixture.expected.fingerprint);
  });
  it.each(golden.decisions)("decision: $id", async (fixture) => {
    const profile = getProfile(fixture.profileId!);
    const parsed = parseInput(JSON.stringify(fixture.input), profile, "json");
    const preview = await buildPreview(parsed.pack, profile, [], 0);
    expect(preview.decisions.map((decision) => decision.status)).toEqual(fixture.expected.statuses);
    for (const code of fixture.expected.codes ?? []) {
      expect(preview.decisions.flatMap((decision) => decision.issues.map((issue) => issue.code))).toContain(code);
    }
  });
  it.each(golden.registry)("registry: $id", (fixture) => {
    const fetch = vi.fn(() => {
      throw new Error("Network must never be requested.");
    });
    vi.stubGlobal("fetch", fetch);
    try {
      if (fixture.schemaId)
        expect(validateSchema(fixture.schemaId, fixture.input)[0]).toMatchObject({
          code: fixture.expected.code,
          instancePath: fixture.expected.path,
        });
      else expect(() => assertLocalSchemaReferences([fixture.input])).toThrow(fixture.expected.code);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("schema boundary guarantees", () => {
  it("covers every registered contract with explicit valid and invalid fixtures", () => {
    // Target-adapter contracts have their own TypeScript conformance suite.
    // Every registered root schema, including backup v2, has shared fixtures.
    const sharedIds = ACTIVE_SCHEMA_IDS.filter((id) => !Object.values(TARGET_SCHEMA_IDS).includes(id));
    expect(ACTIVE_SCHEMA_IDS).toHaveLength(24);
    expect(sharedIds).toHaveLength(17);
    for (const id of sharedIds) {
      expect(golden.schemas.some((item) => item.schemaId === id && item.expected.valid)).toBe(true);
      expect(golden.schemas.some((item) => item.schemaId === id && !item.expected.valid)).toBe(true);
    }
    for (const profile of BUILTIN_PROFILES) {
      expect(validateSchema(SCHEMA_IDS.profile, profile)).toEqual([]);
      expect(validateSchema(RECORD_SCHEMA_IDS[profile.id], profile.exampleRecord)).toEqual([]);
    }
    // Catalog evidence can accumulate across multiple accepted enrichments;
    // the per-candidate pack limit must not make a genuine export unrestorable.
    const backup = structuredClone(golden.schemas.find((item) => item.id === "workspace-backup-valid")!.input) as {
      catalog: Array<{ evidence: unknown[] }>;
    };
    backup.catalog[0].evidence = Array.from({ length: 201 }, (_, i) => ({ provider: `Synthetic source ${i}` }));
    expect(validateSchema(SCHEMA_IDS.backup, backup)).toEqual([]);
  });
  it("keeps the shared backup v2 positive case valid at the deeper integrity boundary", async () => {
    const fixture = golden.schemas.find((item) => item.id === "workspace-backup-v2-valid")!;
    expect(validateSchema(SCHEMA_IDS.backupV2, fixture.input)).toEqual([]);
    await expect(validateWorkspaceBackup(fixture.input)).resolves.toEqual(fixture.input);
  });
  it("returns one bounded diagnostic for adversarial properties without exposing values", () => {
    const input = { unexpected: "private value must not be reflected" };
    for (let i = 0; i < 20000; i++) Object.assign(input, { [`extra/${i}~`]: [] });
    const errors = validateSchema(SCHEMA_IDS.profile, input);
    expect(errors).toHaveLength(MAX_SCHEMA_ERRORS);
    expect(JSON.stringify(errors)).not.toContain("private value");
    expect(Object.keys(errors[0]).sort()).toEqual(["code", "instancePath", "keyword", "message", "schemaId"]);
    const profile = { ...BUILTIN_PROFILES[0], ["x".repeat(10000)]: true };
    const bounded = validateSchema(SCHEMA_IDS.profile, profile)[0];
    expect(bounded.instancePath.length).toBeLessThanOrEqual(MAX_SCHEMA_PATH_LENGTH);
    expect(bounded.message.length).toBeLessThanOrEqual(MAX_SCHEMA_MESSAGE_LENGTH);
    expect(validateSchema(SCHEMA_IDS.profile, { ...BUILTIN_PROFILES[0], "a/b~c": true })[0].instancePath).toBe(
      "/a~1b~0c",
    );
  });
  it("rejects deep, cyclic, and oversized object graphs before schema traversal", () => {
    let deep: unknown = {};
    for (let i = 0; i < 70; i++) deep = { nested: deep };
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    for (const value of [deep, cyclic, new Array(1_000_001).fill(null)]) {
      expect(validateSchema(SCHEMA_IDS.pack, value)[0].code).toBe("schema_resource_limit");
    }
  });
  it("rejects unresolved references and retains opaque schema-like record content", () => {
    expect(() => assertLocalSchemaReferences([{ $id: "urn:local", $ref: "missing.json" }])).toThrow(
      "schema_reference_unregistered",
    );
    const data = {
      ...getProfile("prompt-vault-prompt").exampleRecord,
      outputSchema: { $ref: "https://example.invalid/untrusted", code: "throw new Error()" },
    };
    expect(validateSchema(RECORD_SCHEMA_IDS["prompt-vault-prompt"], data)).toEqual([]);
  });
  it("adds structural checks without replacing domain identity and target checks", async () => {
    const fixture = golden.decisions.find((item) => item.id === "identity-delimiter")!;
    const pack = fixture.input as InfusionPack;
    expect(validateSchema(SCHEMA_IDS.pack, pack)).toEqual([]);
    expect(
      validateRecord(pack.records[0].data, [], getProfile(fixture.profileId!)).some(
        (issue) => issue.code === "identity_field_ambiguous_delimiter",
      ),
    ).toBe(true);
    const backup = golden.schemas.find((item) => item.id === "workspace-backup-valid")!.input;
    expect(validateSchema(SCHEMA_IDS.backup, backup)).toEqual([]);
    await expect(validateWorkspaceBackup(backup)).rejects.toThrow(/fingerprint/);
  });
  it("publishes an application-owned immutable error instead of Ajv details", () => {
    try {
      assertSchema(SCHEMA_IDS.applyRequest, {});
      throw new Error("Accepted malformed request");
    } catch (error) {
      expect(error).toBeInstanceOf(SchemaValidationError);
      const failure = error as SchemaValidationError;
      expect(failure.code).toBe("schema_validation_failed");
      expect(Object.isFrozen(failure.errors)).toBe(true);
      expect(Object.isFrozen(failure.errors[0])).toBe(true);
    }
  });
});

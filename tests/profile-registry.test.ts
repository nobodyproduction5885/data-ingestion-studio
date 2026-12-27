import { describe, expect, it, vi } from "vitest";
import baseline from "../fixtures/profiles/builtin-contract-digests.v1.json" with { type: "json" };
import { BUILTIN_PROFILES, createProfileRegistry, getProfile } from "../src/core/profiles";
import { buildIdentityKey, sha256Hex, stableStringify } from "../src/core/canonical";
import { buildLlmRequest } from "../src/core/prompt";
import { DOMAIN_VALIDATORS } from "../src/core/domain-validators";
import { buildPreview } from "../src/core/preview";
import { validateRecord } from "../src/core/validation";
import type { ProfileDocument } from "../src/core/types";

describe("declarative reviewed profile registry", () => {
  it.each(baseline)("preserves the complete original contract of $id@$version", async (entry) => {
    const { recordSchemaId, adapter, ...contract } = getProfile(entry.id, entry.version);
    expect(recordSchemaId).toContain(`record-${entry.id}.v1.schema.json`);
    if (adapter) expect(adapter.targetIdAssignment).toBe("target-owned");
    expect(await sha256Hex(stableStringify(contract))).toBe(entry.sha256);
    expect(buildLlmRequest(getProfile(entry.id), [])).toBe(buildLlmRequest(contract, []));
    expect(Object.isFrozen(getProfile(entry.id).exampleRecord)).toBe(true);
  });
  it("retains six reviewed documents and explicit separate domain validators", () => {
    expect(BUILTIN_PROFILES).toHaveLength(6);
    expect(Object.keys(DOMAIN_VALIDATORS)).toHaveLength(5);
    expect(Object.isFrozen(BUILTIN_PROFILES)).toBe(true);
  });
  it("accepts a new reviewed declaration without profile construction code", () => {
    const document = { ...getProfile("prompt-vault-prompt"), id: "reviewed-prompt-fixture" };
    const registry = createProfileRegistry([document]);
    expect(registry.get(document.id, "1.0").recordSchemaId).toBe(document.recordSchemaId);
    document.name = "Caller mutation";
    expect(registry.get(document.id).name).not.toBe(document.name);
  });
  it("rejects duplicate ID/version and refuses implicit multi-version selection", () => {
    const profile = getProfile("prompt-vault-prompt");
    expect(() => createProfileRegistry([profile, profile])).toThrow("profile_duplicate_id_version");
    const registry = createProfileRegistry([profile, { ...profile, version: "2.0" }]);
    expect(() => registry.get(profile.id)).toThrow("profile_version_required");
    expect(registry.get(profile.id, "1.0").version).toBe("1.0");
    expect(registry.get(profile.id, "2.0").version).toBe("2.0");
    expect(() => registry.get(profile.id, "3.0")).toThrow("Unknown infusion profile");
  });
  it.each([
    ["empty identity", { identityFields: [] }],
    ["duplicate identity", { identityFields: ["namespace", "namespace"] }],
    ["invalid identity path", { identityFields: ["namespace.slug"] }],
    ["optional identity", { requiredFields: ["slug", "title", "body"] }],
    ["unprotected identity", { protectedFields: ["slug"] }],
    ["field outside policy", { aliasFields: ["missing"] }],
    ["forbidden allowed field", { forbiddenFields: ["body"] }],
    ["remote schema", { recordSchemaId: "https://unregistered.invalid/profile.json" }],
    [
      "registered non-record schema",
      { recordSchemaId: "https://nobodyworld.local/schemas/infusion-pack.v1.schema.json" },
    ],
    ["missing schema", { recordSchemaId: undefined }],
    ["callback", { validator: "() => true" }],
    ["dynamic module", { modulePath: "./untrusted.js" }],
    ["verification grant", { verification: "official" }],
    [
      "adapter authority",
      {
        adapter: {
          targetApp: "app-prompt-vault",
          identityMapping: "adapter-owned",
          targetIdAssignment: "target-owned",
          contractVersion: "1.0",
          verification: "official",
        },
      },
    ],
    [
      "wrong adapter target",
      {
        adapter: {
          targetApp: "other-app",
          identityMapping: "adapter-owned",
          targetIdAssignment: "target-owned",
          contractVersion: "1.0",
        },
      },
    ],
  ])("rejects %s without fetching", (_label, change) => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    try {
      expect(() => createProfileRegistry([{ ...getProfile("prompt-vault-prompt"), ...change }])).toThrow();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it.each(["bad::namespace", "!!!", 12])("rejects ambiguous example identity %s", (namespace) => {
    const profile = getProfile("prompt-vault-prompt");
    expect(() =>
      createProfileRegistry([{ ...profile, exampleRecord: { ...profile.exampleRecord, namespace } }]),
    ).toThrow("profile_identity_policy_invalid");
  });
  it("validates the declared local record schema for an independently named reviewed profile", () => {
    const profile = createProfileRegistry([{ ...getProfile("prompt-vault-prompt"), id: "reviewed-prompt-fixture" }])
      .profiles[0];
    expect(
      validateRecord({ ...profile.exampleRecord, body: 3 }, [], profile).some((issue) => issue.code === "schema_type"),
    ).toBe(true);
  });
  it("preserves exact version in previews and rejects another declared version", async () => {
    const original = getProfile("prompt-vault-prompt");
    const profile: ProfileDocument = createProfileRegistry([{ ...original, version: "2.0" }]).profiles[0];
    const preview = await buildPreview(
      {
        kind: "nw.infusion-pack",
        schemaVersion: "1.0",
        target: { app: profile.app, profile: profile.id, profileVersion: profile.version },
        source: { kind: "llm", verification: "official" },
        records: [{ data: profile.exampleRecord }],
      },
      profile,
      [],
      0,
    );
    expect(preview.profileVersion).toBe("2.0");
    expect(preview.decisions[0].identityKey).toBe(buildIdentityKey(profile.exampleRecord, profile));
    const wrong = await buildPreview(preview.pack, original, [], 0);
    expect(wrong.decisions[0].status).toBe("unsupported");
    expect(wrong.decisions[0].issues.some((issue) => issue.code === "unsupported_pack_target")).toBe(true);
  });
});

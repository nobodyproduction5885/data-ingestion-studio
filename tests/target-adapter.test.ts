import { describe, expect, it, vi } from "vitest";
import { InMemoryTargetAdapter } from "../src/core/in-memory-target-adapter";
import type { MemoryAdapterOptions } from "../src/core/in-memory-target-adapter";
import {
  ADAPTER_ERROR_CODES,
  adapterFailure,
  snapshotAdapterInput,
  validateTargetApplyReceipt,
} from "../src/core/target-adapter";
import type { ReviewedTargetApplyRequest } from "../src/core/target-adapter";
import { ACTIVE_SCHEMA_IDS, TARGET_SCHEMA_IDS, validateSchema } from "../src/core/schema-validation";
import { defineTargetAdapterConformance } from "./target-adapter-conformance";
import {
  accepted,
  manifestRequest,
  PROMPT_DATA,
  promptSeed,
  reviewedItem,
  reviewedRequest,
  TARGET_UUID,
} from "./target-adapter-fixtures";

const create = (options: Partial<MemoryAdapterOptions> = {}) =>
  InMemoryTargetAdapter.create({
    adapterId: "in-memory-prompt-vault",
    adapterVersion: "0.1.0",
    profileId: "prompt-vault-prompt",
    profileVersion: "1.0",
    ...options,
  });
defineTargetAdapterConformance("transport-neutral in-memory adapter conformance", async (options) => {
  const adapter = await create(options);
  return { adapter, snapshot: () => adapter.inspectState(), advanceVersion: (id) => adapter.advanceTargetVersion(id) };
});

describe("adapter schemas and hostile boundary", () => {
  it("rejects unknown raw properties before canonicalization without prototype effects", async () => {
    const adapter = await create();
    const request = await reviewedRequest(adapter);
    request.items[0].reviewedData = JSON.parse(
      JSON.stringify(PROMPT_DATA).replace(/}$/, ',"__proto__":{"privateHistory":"inert"}}'),
    );
    const before = adapter.inspectState();
    expect(await adapter.apply(request)).toMatchObject({ error: { code: "target_validation_failed" } });
    expect(adapter.inspectState()).toBe(before);
    expect(Object.prototype).not.toHaveProperty("privateHistory");
  });
  it("rejects changed native IDs/tokens on enrichment replay and receipt validation", async () => {
    const adapter = await create({ seeds: [promptSeed()] });
    const item = await reviewedItem(
      { ...PROMPT_DATA, category: "Delivery" },
      {
        operation: "enrich_missing_fields",
        targetRecordId: TARGET_UUID,
        expectedTargetVersionToken: "target-version:42",
      },
    );
    const request = await reviewedRequest(adapter, [item]);
    const receipt = accepted(await adapter.apply(request));
    const before = adapter.inspectState();
    for (const change of [
      { targetRecordId: "different-native-id" },
      { expectedTargetVersionToken: "different-version" },
    ]) {
      const changed = { ...request, items: [{ ...item, ...change }] } as ReviewedTargetApplyRequest;
      expect(await adapter.apply(changed)).toMatchObject({ error: { code: "replay_mismatch" } });
    }
    expect(adapter.inspectState()).toBe(before);
    for (const change of [
      { targetRecordId: "different-native-id" },
      { targetVersionTokenBefore: "different-version" },
      { targetVersionToken: "target-version:42" },
      { verificationAfter: "unverified" },
    ]) {
      expect(
        await validateTargetApplyReceipt(
          { ...receipt, items: [{ ...receipt.items[0], ...change }] },
          request,
          adapter.describe(),
        ),
      ).toBe(false);
    }
  });
  it("rejects a mixed batch when independent policy denies one promotion", async () => {
    const adapter = await create({
      verificationPromotionSupported: true,
      acceptPromotion: (review) => review.studioIdentityKey.endsWith("release-readiness"),
    });
    const action = {
      kind: "request_promotion" as const,
      requestedLevel: "reviewed" as const,
      reason: "Independent review",
    };
    const request = await reviewedRequest(adapter, [
      await reviewedItem(PROMPT_DATA, { verificationAction: action }),
      await reviewedItem({ ...PROMPT_DATA, slug: "zz-denied" }, { verificationAction: action }),
    ]);
    const before = adapter.inspectState();
    expect(await adapter.apply(request)).toMatchObject({ error: { code: "verification_policy_rejected" } });
    expect(adapter.inspectState()).toBe(before);
  });
  it("fails closed for a non-boolean asynchronous target-policy result", async () => {
    const adapter = await create({
      verificationPromotionSupported: true,
      acceptPromotion: (() => Promise.resolve(false)) as unknown as NonNullable<
        MemoryAdapterOptions["acceptPromotion"]
      >,
    });
    const item = await reviewedItem(PROMPT_DATA, {
      verificationAction: { kind: "request_promotion", requestedLevel: "reviewed", reason: "Review" },
    });
    const before = adapter.inspectState();
    expect(await adapter.apply(await reviewedRequest(adapter, [item]))).toMatchObject({
      error: { code: "verification_policy_rejected" },
    });
    expect(adapter.inspectState()).toBe(before);
  });
  it("covers all seven local adapter schemas with positive and negative inputs", async () => {
    const adapter = await create();
    const request = await reviewedRequest(adapter);
    const result = await adapter.apply(request);
    const valid = {
      capabilities: adapter.describe(),
      manifestRequest: manifestRequest(adapter),
      manifest: accepted(adapter.manifest(manifestRequest(adapter))),
      request,
      receipt: accepted(result),
      failure: adapterFailure("request_invalid").error,
      result,
    };
    expect(Object.keys(valid)).toEqual(Object.keys(TARGET_SCHEMA_IDS));
    expect(Object.values(TARGET_SCHEMA_IDS)).toHaveLength(7);
    for (const [key, value] of Object.entries(valid)) {
      const id = TARGET_SCHEMA_IDS[key as keyof typeof TARGET_SCHEMA_IDS];
      expect(ACTIVE_SCHEMA_IDS).toContain(id);
      expect(validateSchema(id, value)).toEqual([]);
      expect(validateSchema(id, { ...value, unexpected: true }).length).toBeGreaterThan(0);
    }
    for (const code of ADAPTER_ERROR_CODES) {
      expect(validateSchema(TARGET_SCHEMA_IDS.failure, adapterFailure(code).error)).toEqual([]);
      expect(validateSchema(TARGET_SCHEMA_IDS.result, adapterFailure(code))).toEqual([]);
    }
  });
  it.each(["delete", "relate", "alias", "classify"])("does not authorize operation %s", async (operation) => {
    const adapter = await create();
    const request = await reviewedRequest(adapter);
    const malformed = { ...request, items: [{ ...request.items[0], operation }] };
    expect(validateSchema(TARGET_SCHEMA_IDS.request, malformed).length).toBeGreaterThan(0);
    expect(await adapter.apply(malformed as ReviewedTargetApplyRequest)).toMatchObject({
      error: { code: "request_invalid" },
    });
  });
  it("requires exact version and add/enrichment target-field shape", async () => {
    const adapter = await create();
    const request = await reviewedRequest(adapter);
    const invalid = [
      { ...request, contractVersion: "2.0" },
      { ...request, items: [{ ...request.items[0], targetRecordId: TARGET_UUID }] },
      { ...request, items: [{ ...request.items[0], operation: "enrich_missing_fields" }] },
      {
        ...request,
        items: [{ ...request.items[0], verificationAction: { kind: "none", requestedLevel: "official" } }],
      },
    ];
    for (const value of invalid) expect(validateSchema(TARGET_SCHEMA_IDS.request, value).length).toBeGreaterThan(0);
  });
  it.each(["depth", "nodes", "bytes", "cycle", "getter", "date", "function", "infinity", "symbol"])(
    "rejects non-JSON or excessive %s without writes",
    async (kind) => {
      const adapter = await create();
      const request = await reviewedRequest(adapter);
      let payload: unknown = null;
      if (kind === "depth") {
        for (let i = 0; i < 40; i++) payload = { child: payload };
      }
      if (kind === "nodes") payload = new Array(100_001).fill(null);
      if (kind === "bytes") payload = "a".repeat(1_000_001);
      if (kind === "cycle") {
        const cycle: Record<string, unknown> = {};
        cycle.self = cycle;
        payload = cycle;
      }
      if (kind === "getter")
        payload = Object.defineProperty({}, "hidden", {
          get: () => {
            throw new Error("Do not execute getters");
          },
        });
      if (kind === "date") payload = new Date();
      if (kind === "function") payload = () => true;
      if (kind === "infinity") payload = Infinity;
      if (kind === "symbol") payload = { [Symbol("opaque")]: true };
      request.items[0].reviewedData.payload = payload;
      const before = adapter.inspectState();
      expect((await adapter.apply(request)).ok).toBe(false);
      expect(adapter.inspectState()).toBe(before);
    },
  );
  it("rejects encoded byte overflow and applies advertised byte limits", async () => {
    expect(() => snapshotAdapterInput({ text: "\n".repeat(20) }, 30)).toThrow("limits_exceeded");
    const adapter = await create({ maxRequestBytes: 50 });
    expect(await adapter.apply(await reviewedRequest(adapter))).toMatchObject({ error: { code: "limits_exceeded" } });
  });
  it("rejects sensitive source/evidence and does not reflect imported values in failures", async () => {
    const adapter = await create();
    const request = await reviewedRequest(adapter);
    request.source.generator = "Bearer syntheticCredentialValueForTestingOnly";
    const result = await adapter.apply(request);
    expect(result).toMatchObject({ error: { code: "target_validation_failed" } });
    expect(JSON.stringify(result)).not.toContain("syntheticCredential");
    request.source.generator = "Synthetic fixture";
    request.items[0].reviewedEvidence = [{ note: "Bearer syntheticCredentialValueForTestingOnly" }];
    expect(await adapter.apply(request)).toMatchObject({ error: { code: "target_validation_failed" } });
  });
  it("captures callers before async work and freezes nested capability/receipt outputs", async () => {
    const adapter = await create();
    const request = await reviewedRequest(adapter);
    const pending = adapter.apply(request);
    request.items[0].reviewedData.body = "Caller changed this after submission.";
    const receipt = accepted(await pending);
    expect(Object.isFrozen(receipt.items[0].verificationAction)).toBe(true);
    expect(Object.isFrozen(adapter.describe().supportedProfiles[0])).toBe(true);
    expect(() => receipt.items.push(receipt.items[0])).toThrow();
    expect(accepted(adapter.receipt(receipt.receiptId))).toEqual(receipt);
  });
  it("keeps opaque output-schema text inert and makes no network requests", async () => {
    const adapter = await create();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    try {
      const item = await reviewedItem({
        ...PROMPT_DATA,
        outputSchema: { $ref: "https://untrusted.invalid", code: "throw new Error('inert')" },
      });
      expect((await adapter.apply(await reviewedRequest(adapter, [item]))).ok).toBe(true);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("refuses downgrades and policy exceptions atomically", async () => {
    const action = {
      kind: "request_promotion" as const,
      requestedLevel: "reviewed" as const,
      reason: "Explicit review",
    };
    const adapter = await create({
      seeds: [promptSeed()],
      verificationPromotionSupported: true,
      acceptPromotion: () => true,
    });
    const item = await reviewedItem(
      { ...PROMPT_DATA, category: "Delivery" },
      {
        operation: "enrich_missing_fields",
        targetRecordId: TARGET_UUID,
        expectedTargetVersionToken: "target-version:42",
        verificationAction: action,
      },
    );
    const before = adapter.inspectState();
    expect(await adapter.apply(await reviewedRequest(adapter, [item]))).toMatchObject({
      error: { code: "verification_policy_rejected" },
    });
    expect(adapter.inspectState()).toBe(before);
    const failing = await create({
      verificationPromotionSupported: true,
      acceptPromotion: () => {
        throw new Error("Private target internals");
      },
    });
    const initial = failing.inspectState();
    expect(
      await failing.apply(
        await reviewedRequest(failing, [await reviewedItem(PROMPT_DATA, { verificationAction: action })]),
      ),
    ).toMatchObject({ error: { code: "apply_atomicity_failed" } });
    expect(failing.inspectState()).toBe(initial);
  });
  it("rechecks state after async preparation and target policy, before swapping", async () => {
    const adapter: InMemoryTargetAdapter = await create({
      seeds: [promptSeed()],
      verificationPromotionSupported: true,
      acceptPromotion: () => {
        adapter.advanceTargetVersion(TARGET_UUID);
        return true;
      },
    });
    const item = await reviewedItem(
      { ...PROMPT_DATA, slug: "new-prompt" },
      { verificationAction: { kind: "request_promotion", requestedLevel: "reviewed", reason: "Review" } },
    );
    expect(await adapter.apply(await reviewedRequest(adapter, [item]))).toMatchObject({
      error: { code: "target_revision_stale" },
    });
    const state = JSON.parse(adapter.inspectState());
    expect(state.records).toHaveLength(1);
    expect(state.receipts).toHaveLength(0);
    expect(state.nextId).toBe(1);
  });
  it("rejects invalid receipt time before any writes", async () => {
    const adapter = await create({ clock: () => "invalid" });
    const before = adapter.inspectState();
    expect(await adapter.apply(await reviewedRequest(adapter))).toMatchObject({ error: { code: "receipt_invalid" } });
    expect(adapter.inspectState()).toBe(before);
  });
  it("rejects malformed, partial, mismatched and unauthorized-promotion receipts", async () => {
    const adapter = await create();
    const request = await reviewedRequest(adapter);
    const receipt = accepted(await adapter.apply(request));
    const bad = [
      {},
      { ...receipt, items: [] },
      { ...receipt, items: [...receipt.items, receipt.items[0]] },
      { ...receipt, previewDigest: "0".repeat(64) },
      { ...receipt, profileVersion: "2.0" },
      { ...receipt, requestFingerprint: "0".repeat(64) },
      { ...receipt, targetRevisionAfter: receipt.targetRevisionBefore },
      { ...receipt, items: [{ ...receipt.items[0], candidateId: "not-selected" }] },
      { ...receipt, items: [{ ...receipt.items[0], candidateFingerprint: "0".repeat(64) }] },
      { ...receipt, items: [{ ...receipt.items[0], targetFingerprint: "0".repeat(64) }] },
      { ...receipt, items: [{ ...receipt.items[0], verificationAfter: "official" }] },
      { ...receipt, undo: { token: "unsupported" } },
    ];
    for (const value of bad) expect(await validateTargetApplyReceipt(value, request, adapter.describe())).toBe(false);
    expect(
      await validateTargetApplyReceipt(
        receipt,
        { ...request, items: [request.items[0], request.items[0]] },
        adapter.describe(),
      ),
    ).toBe(false);
  });
  it("returns bounded lookup and manifest shape failures", async () => {
    const adapter = await create();
    expect(adapter.receipt("absent")).toMatchObject({ error: { code: "receipt_not_found" } });
    expect(adapter.receipt("")).toMatchObject({ error: { code: "request_invalid" } });
    expect(adapter.receipt("x".repeat(129))).toMatchObject({ error: { code: "request_invalid" } });
    expect(adapter.manifest({ ...manifestRequest(adapter), cursor: "x".repeat(129) })).toMatchObject({
      error: { code: "request_invalid" },
    });
    const circular = manifestRequest(adapter) as unknown as Record<string, unknown>;
    circular.self = circular;
    expect(adapter.manifest(circular as never)).toMatchObject({ error: { code: "request_invalid" } });
  });
  it("validates and clones seed fixtures and fails closed for invalid configuration", async () => {
    const seed = promptSeed();
    const adapter = await create({ seeds: [seed] });
    const before = adapter.inspectState();
    seed.data.title = "Changed caller seed";
    expect(adapter.inspectState()).toBe(before);
    await expect(create({ seeds: [promptSeed(), promptSeed()] })).rejects.toThrow("target_identity_exists");
    await expect(create({ seeds: [promptSeed({ data: { ...PROMPT_DATA, body: 3 } })] })).rejects.toThrow(
      "target_validation_failed",
    );
    await expect(create({ profileVersion: "2.0" })).rejects.toThrow("Unknown infusion profile");
    await expect(create({ maxManifestPageSize: 101 })).rejects.toThrow();
    expect(() => adapter.advanceTargetVersion("unknown")).toThrow("target_record_missing");
  });
});

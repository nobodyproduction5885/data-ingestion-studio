import { describe, expect, it } from "vitest";
import { sha256Hex } from "../src/core/canonical";
import { TARGET_SCHEMA_IDS, validateSchema } from "../src/core/schema-validation";
import { validateTargetApplyReceipt } from "../src/core/target-adapter";
import type { AdapterErrorCode, ReviewedTargetApplyRequest } from "../src/core/target-adapter";
import {
  accepted,
  manifestRequest,
  PROMPT_DATA,
  PROMPT_PROFILE,
  promptSeed,
  reviewedItem,
  reviewedRequest,
  TARGET_UUID,
} from "./target-adapter-fixtures";
import type { ConformanceDriver, ConformanceFactory } from "./target-adapter-fixtures";

async function unchanged(driver: ConformanceDriver, request: ReviewedTargetApplyRequest, code: AdapterErrorCode) {
  const before = await driver.snapshot();
  const result = await driver.adapter.apply(request);
  expect(result).toMatchObject({ ok: false, error: { contractVersion: "1.0", code } });
  expect(validateSchema(TARGET_SCHEMA_IDS.result, result)).toEqual([]);
  expect(await driver.snapshot()).toBe(before);
}
export function defineTargetAdapterConformance(name: string, create: ConformanceFactory) {
  describe(name, () => {
    it("discovers exact capabilities independently of implementation version", async () => {
      const { adapter } = await create();
      const capabilities = adapter.describe();
      expect(validateSchema(TARGET_SCHEMA_IDS.capabilities, capabilities)).toEqual([]);
      expect(capabilities).toMatchObject({
        contractVersion: "1.0",
        adapterVersion: "0.1.0",
        targetApp: "app-prompt-vault",
        supportedProfiles: [{ profileId: PROMPT_PROFILE.id, profileVersion: "1.0" }],
        undoSupported: false,
        verificationPromotionSupported: false,
      });
      expect(capabilities.supportedOperations).toEqual(["add", "enrich_missing_fields"]);
    });
    it("pages first/middle/final manifests without exposing data, evidence or histories", async () => {
      const seeds = Array.from({ length: 5 }, (_, i) =>
        promptSeed({
          targetRecordId: `native-id:${i}`,
          data: { ...PROMPT_DATA, slug: `fixture-${i}` },
          targetIdentity: { scheme: "slug", value: `fixture-${i}` },
        }),
      );
      const driver = await create({ seeds, maxManifestPageSize: 2 });
      const before = await driver.snapshot();
      const first = accepted(driver.adapter.manifest(manifestRequest(driver.adapter)));
      const middle = accepted(driver.adapter.manifest(manifestRequest(driver.adapter, 2, first.nextCursor!)));
      const last = accepted(driver.adapter.manifest(manifestRequest(driver.adapter, 2, middle.nextCursor!)));
      expect([first.items.length, middle.items.length, last.items.length]).toEqual([2, 2, 1]);
      expect(last.nextCursor).toBeNull();
      const items = [...first.items, ...middle.items, ...last.items];
      expect(new Set(items.map((item) => item.targetRecordId)).size).toBe(5);
      for (const page of [first, middle, last]) expect(validateSchema(TARGET_SCHEMA_IDS.manifest, page)).toEqual([]);
      for (const item of items)
        expect(Object.keys(item).sort()).toEqual(
          [
            "fingerprint",
            "studioIdentityKey",
            "targetIdentity",
            "targetRecordId",
            "targetVersionToken",
            "verification",
          ].sort(),
        );
      expect(await driver.snapshot()).toBe(before);
    });
    it("returns an empty bounded manifest", async () => {
      const { adapter } = await create();
      expect(accepted(adapter.manifest(manifestRequest(adapter)))).toMatchObject({ items: [], nextCursor: null });
    });
    it.each(["malformed", "m1:0:999:2", "m1:0:1:2", "m1:0:2:1", "m1:00:2:2"])(
      "rejects invalid cursor %s",
      async (cursor) => {
        const { adapter } = await create({ seeds: [promptSeed()] });
        expect(adapter.manifest(manifestRequest(adapter, 2, cursor))).toMatchObject({
          ok: false,
          error: { code: "manifest_cursor_invalid" },
        });
      },
    );
    it("rejects stale cursors after a target-owned edit", async () => {
      const driver = await create({
        seeds: [
          promptSeed(),
          promptSeed({ targetRecordId: "another-native-id", data: { ...PROMPT_DATA, slug: "another" } }),
        ],
      });
      const page = accepted(driver.adapter.manifest(manifestRequest(driver.adapter, 1)));
      await driver.advanceVersion(TARGET_UUID);
      expect(driver.adapter.manifest(manifestRequest(driver.adapter, 1, page.nextCursor!))).toMatchObject({
        ok: false,
        error: { code: "manifest_cursor_invalid" },
      });
    });
    it.each([0, -1, 1.5, 101])("rejects invalid page size %s", async (limit) => {
      const { adapter } = await create();
      expect(adapter.manifest(manifestRequest(adapter, limit))).toMatchObject({
        ok: false,
        error: { code: "request_invalid" },
      });
    });
    it("enforces advertised page and apply bounds", async () => {
      const driver = await create({ maxManifestPageSize: 1, maxApplyItems: 1 });
      expect(driver.adapter.manifest(manifestRequest(driver.adapter, 2))).toMatchObject({
        ok: false,
        error: { code: "limits_exceeded" },
      });
      await unchanged(
        driver,
        await reviewedRequest(driver.adapter, [
          await reviewedItem(),
          await reviewedItem({ ...PROMPT_DATA, slug: "second" }),
        ]),
        "limits_exceeded",
      );
    });
    it("generates a target UUID for the Studio natural key and keeps imported official unverified", async () => {
      const driver = await create();
      const request = await reviewedRequest(driver.adapter);
      const receipt = accepted(await driver.adapter.apply(request));
      const item = receipt.items[0];
      expect(item.studioIdentityKey).toBe("prompt-vault-prompt::software-delivery::release-readiness");
      expect(item.targetRecordId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(item.targetRecordId).not.toBe(item.studioIdentityKey);
      expect(item).toMatchObject({
        verificationBefore: null,
        verificationAfter: "unverified",
        verificationAction: { kind: "none" },
        targetVersionTokenBefore: null,
      });
      expect(receipt.targetRevisionBefore).toBe(request.expectedTargetRevision);
      expect(receipt.targetRevisionAfter).toBe(driver.adapter.revision());
      expect(await validateTargetApplyReceipt(receipt, request, driver.adapter.describe())).toBe(true);
      expect(accepted(driver.adapter.receipt(receipt.receiptId))).toEqual(receipt);
      expect(accepted(driver.adapter.manifest(manifestRequest(driver.adapter))).items[0]).toMatchObject({
        targetRecordId: item.targetRecordId,
        verification: "unverified",
      });
    });
    it("maps enrichment to the existing target UUID and version, preserving verification", async () => {
      const driver = await create({ seeds: [promptSeed()] });
      const request = await reviewedRequest(driver.adapter, [
        await reviewedItem(
          { ...PROMPT_DATA, category: "Delivery" },
          {
            operation: "enrich_missing_fields",
            targetRecordId: TARGET_UUID,
            expectedTargetVersionToken: "target-version:42",
          },
        ),
      ]);
      const receipt = accepted(await driver.adapter.apply(request));
      expect(receipt.items[0]).toMatchObject({
        targetRecordId: TARGET_UUID,
        targetVersionTokenBefore: "target-version:42",
        verificationBefore: "reviewed",
        verificationAfter: "reviewed",
      });
      expect(receipt.items[0].targetVersionToken).not.toBe("target-version:42");
      expect(receipt.items[0].targetFingerprint).toBe(request.items[0].candidateFingerprint);
      expect(await validateTargetApplyReceipt(receipt, request, driver.adapter.describe())).toBe(true);
    });
    it("rejects stale target revisions with zero writes", async () => {
      const driver = await create();
      await unchanged(
        driver,
        await reviewedRequest(driver.adapter, undefined, { expectedTargetRevision: "revision:stale" }),
        "target_revision_stale",
      );
    });
    it("rejects a raced target version even with the current target revision", async () => {
      const driver = await create({ seeds: [promptSeed()] });
      const item = await reviewedItem(
        { ...PROMPT_DATA, category: "Delivery" },
        {
          operation: "enrich_missing_fields",
          targetRecordId: TARGET_UUID,
          expectedTargetVersionToken: "target-version:42",
        },
      );
      await driver.advanceVersion(TARGET_UUID);
      await unchanged(driver, await reviewedRequest(driver.adapter, [item]), "target_version_stale");
    });
    it("exact and reordered replay return the original immutable receipt without writes", async () => {
      const driver = await create();
      const request = await reviewedRequest(driver.adapter, [
        await reviewedItem(),
        await reviewedItem({ ...PROMPT_DATA, slug: "second" }),
      ]);
      const receipt = accepted(await driver.adapter.apply(request));
      const after = await driver.snapshot();
      expect(accepted(await driver.adapter.apply(request))).toEqual(receipt);
      expect(accepted(await driver.adapter.apply({ ...request, items: [...request.items].reverse() }))).toEqual(
        receipt,
      );
      expect(
        accepted(
          await driver.adapter.apply({
            ...request,
            items: request.items.map((item) => ({ ...item, verificationAction: { kind: "none" } })),
          }),
        ),
      ).toEqual(receipt);
      expect(await driver.snapshot()).toBe(after);
    });
    it("concurrent exact submissions return one receipt", async () => {
      const driver = await create();
      const request = await reviewedRequest(driver.adapter);
      const receipts = await Promise.all([driver.adapter.apply(request), driver.adapter.apply(request)]);
      expect(accepted(receipts[0])).toEqual(accepted(receipts[1]));
      expect(accepted(driver.adapter.manifest(manifestRequest(driver.adapter))).items).toHaveLength(1);
    });
    it("concurrent distinct requests cannot overwrite an intervening commit", async () => {
      const driver = await create();
      const a = await reviewedRequest(driver.adapter);
      const b = await reviewedRequest(driver.adapter, [await reviewedItem({ ...PROMPT_DATA, slug: "second" })], {
        requestId: "review:second",
        previewDigest: await sha256Hex("second"),
      });
      const results = await Promise.all([driver.adapter.apply(a), driver.adapter.apply(b)]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok)[0]).toMatchObject({ error: { code: "target_revision_stale" } });
      expect(accepted(driver.adapter.manifest(manifestRequest(driver.adapter))).items).toHaveLength(1);
    });
    it.each([
      "requestId",
      "previewDigest",
      "revision",
      "selection",
      "fingerprint",
      "data",
      "evidence",
      "source",
      "action",
    ])("rejects replay mismatch: %s", async (field) => {
      const driver = await create();
      const request = await reviewedRequest(driver.adapter);
      accepted(await driver.adapter.apply(request));
      const changed = structuredClone(request);
      if (field === "requestId") changed.requestId = "different-review";
      if (field === "previewDigest") changed.previewDigest = "f".repeat(64);
      if (field === "revision") changed.expectedTargetRevision = driver.adapter.revision();
      if (field === "selection") changed.items[0].candidateId = "different-candidate";
      if (field === "fingerprint") changed.items[0].candidateFingerprint = "f".repeat(64);
      if (field === "data") changed.items[0].reviewedData.body = "Changed request content.";
      if (field === "evidence") changed.items[0].reviewedEvidence = [{ title: "Changed evidence" }];
      if (field === "source") changed.source.verification = "reviewed";
      if (field === "action")
        changed.items[0].verificationAction = {
          kind: "request_promotion",
          requestedLevel: "official",
          reason: "Reviewed",
        };
      await unchanged(driver, changed, "replay_mismatch");
    });
    it("exact replay remains historical after a later target edit", async () => {
      const driver = await create();
      const request = await reviewedRequest(driver.adapter);
      const receipt = accepted(await driver.adapter.apply(request));
      await driver.advanceVersion(receipt.items[0].targetRecordId);
      const before = await driver.snapshot();
      expect(accepted(await driver.adapter.apply(request))).toEqual(receipt);
      expect(await driver.snapshot()).toBe(before);
    });
    it.each(["adapterId", "adapterVersion", "targetApp"])("rejects a mismatched %s", async (key) => {
      const driver = await create();
      await unchanged(driver, { ...(await reviewedRequest(driver.adapter)), [key]: "different" }, "adapter_mismatch");
      expect(driver.adapter.manifest({ ...manifestRequest(driver.adapter), [key]: "different" })).toMatchObject({
        error: { code: "adapter_mismatch" },
      });
    });
    it.each(["profileId", "profileVersion"])("rejects unsupported %s", async (key) => {
      const driver = await create();
      await unchanged(
        driver,
        { ...(await reviewedRequest(driver.adapter)), [key]: "different" },
        "profile_unsupported",
      );
      expect(driver.adapter.manifest({ ...manifestRequest(driver.adapter), [key]: "different" })).toMatchObject({
        error: { code: "profile_unsupported" },
      });
    });
    it("rejects a valid but unadvertised operation", async () => {
      const driver = await create({ supportedOperations: ["enrich_missing_fields"] });
      await unchanged(driver, await reviewedRequest(driver.adapter), "operation_unsupported");
    });
    it.each(["candidate_identity_mismatch", "candidate_fingerprint_mismatch", "target_validation_failed"] as const)(
      "revalidates %s before mutation",
      async (code) => {
        const driver = await create();
        const request = await reviewedRequest(driver.adapter);
        if (code === "candidate_identity_mismatch") request.items[0].studioIdentityKey += "-changed";
        if (code === "candidate_fingerprint_mismatch") request.items[0].candidateFingerprint = "0".repeat(64);
        if (code === "target_validation_failed") request.items[0].reviewedData.body = 12;
        await unchanged(driver, request, code);
      },
    );
    it("rejects an existing identity on add and a missing target on enrichment", async () => {
      const driver = await create({ seeds: [promptSeed()] });
      await unchanged(driver, await reviewedRequest(driver.adapter), "target_identity_exists");
      const item = await reviewedItem(PROMPT_DATA, {
        operation: "enrich_missing_fields",
        targetRecordId: "absent-target",
        expectedTargetVersionToken: "v:1",
      });
      await unchanged(driver, await reviewedRequest(driver.adapter, [item]), "target_record_missing");
    });
    it("cannot attach an enrichment to a different native identity", async () => {
      const driver = await create({ seeds: [promptSeed()] });
      const item = await reviewedItem(
        { ...PROMPT_DATA, slug: "other" },
        {
          operation: "enrich_missing_fields",
          targetRecordId: TARGET_UUID,
          expectedTargetVersionToken: "target-version:42",
        },
      );
      await unchanged(driver, await reviewedRequest(driver.adapter, [item]), "candidate_identity_mismatch");
    });
    it("rejects populated-field conflicts instead of overwriting the target", async () => {
      const driver = await create({ seeds: [promptSeed()] });
      const item = await reviewedItem(
        { ...PROMPT_DATA, title: "Changed title" },
        {
          operation: "enrich_missing_fields",
          targetRecordId: TARGET_UUID,
          expectedTargetVersionToken: "target-version:42",
        },
      );
      await unchanged(driver, await reviewedRequest(driver.adapter, [item]), "target_validation_failed");
    });
    it("rolls back all items, ID/token allocation and receipts when a later item fails", async () => {
      const driver = await create();
      const request = await reviewedRequest(driver.adapter, [
        await reviewedItem(),
        await reviewedItem({ ...PROMPT_DATA, slug: "zz-invalid" }, { candidateFingerprint: "0".repeat(64) }),
      ]);
      await unchanged(driver, request, "candidate_fingerprint_mismatch");
      const valid = accepted(await driver.adapter.apply(await reviewedRequest(driver.adapter)));
      expect(valid.items[0].targetRecordId).toBe("00000000-0000-4000-8000-000000000001");
      expect(valid.items[0].targetVersionToken).toBe("version:1");
    });
    it("default no-promotion never consults target policy even when capability supports promotion", async () => {
      let calls = 0;
      const driver = await create({
        verificationPromotionSupported: true,
        acceptPromotion: () => {
          calls++;
          return true;
        },
      });
      const receipt = accepted(await driver.adapter.apply(await reviewedRequest(driver.adapter)));
      expect(receipt.items[0].verificationAfter).toBe("unverified");
      expect(calls).toBe(0);
    });
    it("rejects unsupported explicit promotion with zero writes", async () => {
      const driver = await create();
      const item = await reviewedItem(PROMPT_DATA, {
        verificationAction: {
          kind: "request_promotion",
          requestedLevel: "reviewed",
          reason: "Target review completed",
        },
      });
      await unchanged(driver, await reviewedRequest(driver.adapter, [item]), "verification_action_unsupported");
    });
    it("capability and explicit intent cannot override independent target policy denial", async () => {
      const driver = await create({ verificationPromotionSupported: true });
      const item = await reviewedItem(PROMPT_DATA, {
        verificationAction: { kind: "request_promotion", requestedLevel: "official", reason: "Imported claim" },
      });
      await unchanged(driver, await reviewedRequest(driver.adapter, [item]), "verification_policy_rejected");
    });
    it("accepts explicit promotion only after target policy accepts independent evidence", async () => {
      const driver = await create({
        verificationPromotionSupported: true,
        acceptPromotion: (review) => review.reviewedEvidence.some((e) => e.sourceRecordId === "target-reviewed:1"),
      });
      const item = await reviewedItem(PROMPT_DATA, {
        reviewedEvidence: [{ sourceRecordId: "target-reviewed:1" }],
        verificationAction: {
          kind: "request_promotion",
          requestedLevel: "reviewed",
          reason: "Target review completed",
        },
      });
      const request = await reviewedRequest(driver.adapter, [item]);
      const receipt = accepted(await driver.adapter.apply(request));
      expect(receipt.items[0]).toMatchObject({
        verificationBefore: null,
        verificationAfter: "reviewed",
        verificationAction: item.verificationAction,
      });
      expect(await validateTargetApplyReceipt(receipt, request, driver.adapter.describe())).toBe(true);
    });
    it("rejects empty and repeated candidate/identity selections on first apply", async () => {
      const driver = await create();
      const item = await reviewedItem();
      for (const items of [[], [item, item], [item, { ...item, candidateId: "another" }]]) {
        await unchanged(driver, await reviewedRequest(driver.adapter, items), "request_invalid");
      }
    });
  });
}

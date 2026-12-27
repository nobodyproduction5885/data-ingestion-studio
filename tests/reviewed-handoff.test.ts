import { describe, expect, it } from "vitest";
import { sha256Hex, stableStringify } from "../src/core/canonical";
import { assertGenerationBriefDigest, buildGenerationBrief } from "../src/core/generation-brief";
import { buildPreview, assertPreviewDigest } from "../src/core/preview";
import { BUILTIN_PROFILES, getProfile } from "../src/core/profiles";
import { createPersistedPreviewSnapshot, type PersistedPreviewSnapshot } from "../src/core/review-contract";
import {
  assertReviewSession,
  assertSessionRevision,
  createReviewSessionRecord,
  renderReviewSession,
  selectReviewedCandidates,
} from "../src/core/review-session";
import { assertReviewedHandoffDigest, buildReviewedHandoff } from "../src/core/reviewed-handoff";
import { assertSchema, SCHEMA_IDS, validateSchema } from "../src/core/schema-validation";
import type { CatalogRecord, InfusionPack } from "../src/core/types";
import historical from "../fixtures/storage/studio-v2.json" with { type: "json" };

const profile = getProfile("prompt-vault-prompt");
const historicalSnapshot = historical.database.stores
  .find((store) => store.name === "previews")!
  .values.find((value) => (value as { state?: string }).state === "active") as unknown as PersistedPreviewSnapshot;
const historicalRecord = historical.database.stores.find((store) => store.name === "catalog")!
  .values[0] as unknown as CatalogRecord;

async function fixture() {
  const pack: InfusionPack = {
    kind: "nw.infusion-pack",
    schemaVersion: "1.0",
    target: { app: profile.app, profile: profile.id, profileVersion: profile.version },
    source: { kind: "manual", verification: "official", sourceName: "Synthetic review" },
    records: [
      {
        data: { ...historicalRecord.data, category: "Reference procedure" },
        evidence: [{ provider: "Synthetic source" }],
      },
      {
        data: {
          ...profile.exampleRecord,
          namespace: "synthetic",
          slug: "new-reference",
          title: "Seasonal recipe index",
        },
        evidence: [],
      },
      {
        data: {
          ...profile.exampleRecord,
          namespace: "synthetic",
          slug: "ocean-reference",
          title: "Ocean mapping blueprint",
        },
        evidence: [],
      },
      { data: { ...historicalRecord.data, body: "Changed populated protected content" }, evidence: [] },
    ],
  };
  const snapshot = createPersistedPreviewSnapshot(await buildPreview(pack, profile, [historicalRecord], 7));
  const session = createReviewSessionRecord(snapshot);
  return { snapshot, session };
}

describe("generation brief v1", () => {
  it.each(BUILTIN_PROFILES)("validates exact binding and deterministic digest for $id", async (selected) => {
    const first = await buildGenerationBrief(selected, []);
    expect(await buildGenerationBrief(selected, [])).toEqual(first);
    expect(first.target).toEqual({ app: selected.app, profile: selected.id, profileVersion: selected.version });
    expect(first.profileDigest).toBe(await sha256Hex(stableStringify(selected)));
    expect(first.recordSchemaId).toBe(selected.recordSchemaId);
    expect(first.expectedOutput).toBe("nw.infusion-pack@1.0");
    await assertGenerationBriefDigest(first);
  });
  it("bounds, filters, deduplicates and sorts only local identities without private data", async () => {
    const records = Array.from({ length: 220 }, (_, index) => ({
      ...historicalRecord,
      identityKey: profile.id + "::synthetic::" + String(index).padStart(3, "0"),
      data: { privatePayload: "never included" },
    }));
    const brief = await buildGenerationBrief(profile, [
      historicalRecord,
      ...records,
      records[0],
      { ...records[0], profileId: "another-profile" },
      { ...records[1], profileVersion: "older" },
    ]);
    expect(brief.existingStudioIdentityKeys).toHaveLength(200);
    expect(JSON.stringify(brief)).not.toContain("privatePayload");
    expect(await buildGenerationBrief(profile, [...[...records].reverse(), historicalRecord])).toEqual(brief);
    const empty = await buildGenerationBrief(profile, records, { maxRecords: 2, manifestLimit: 0 });
    expect(empty.existingStudioIdentityKeys).toEqual([]);
    expect(empty.instructions).toContain("no more than 2 records");
    expect(empty.generationBriefDigest).not.toBe(brief.generationBriefDigest);
  });
  it.each([
    { manifestLimit: 201 },
    { manifestLimit: -1 },
    { maxRecords: 0 },
    { maxRecords: 10001 },
    { maxRecords: 1.5 },
  ])("rejects invalid generation limits %j", async (limits) => {
    await expect(buildGenerationBrief(profile, [], limits)).rejects.toThrow("generation_limits_invalid");
  });
  it("rejects modified profiles, credential identities and changed digest material", async () => {
    await expect(buildGenerationBrief({ ...profile, app: "wrong" }, [])).rejects.toThrow("generation_profile_mismatch");
    await expect(
      buildGenerationBrief(profile, [{ ...historicalRecord, identityKey: profile.id + "::ghp_" + "x".repeat(30) }]),
    ).rejects.toThrow("sensitive");
    const changed = structuredClone(await buildGenerationBrief(profile, []));
    changed.instructions += " changed";
    await expect(assertGenerationBriefDigest(changed)).rejects.toThrow("generation_brief_digest_mismatch");
    changed.target.app = "wrong";
    await expect(assertGenerationBriefDigest(changed)).rejects.toThrow("generation_binding_mismatch");
  });
});

describe("separate review session v1", () => {
  it("validates actual historical v2 material and reconstructs selection on a clone", async () => {
    await assertPreviewDigest(historicalSnapshot.preview);
    const { snapshot, session } = await fixture();
    const before = structuredClone(snapshot);
    session.selectedCandidateIds = [snapshot.preview.decisions[1].candidateId];
    const rendered = renderReviewSession(snapshot, session);
    expect(rendered.decisions.map((decision) => decision.selected)).toEqual([false, true, false, false]);
    expect(rendered.summary.selected).toBe(1);
    expect(snapshot).toEqual(before);
    expect(rendered).not.toBe(snapshot.preview);
  });
  it("allows empty editing, canonicalizes selected order and rejects empty export", async () => {
    const { snapshot, session } = await fixture();
    const ids = session.selectedCandidateIds;
    expect(selectReviewedCandidates(snapshot, [...ids].reverse()).map((item) => item.candidateId)).toEqual(ids);
    session.selectedCandidateIds = [];
    expect(assertReviewSession(snapshot, session)).toEqual([]);
    await expect(buildReviewedHandoff(snapshot, session)).rejects.toMatchObject({ code: "candidate_selection_empty" });
  });
  it.each([
    "duplicate",
    "unknown",
    "non-applicable",
    "shape",
    "order",
    "binding",
    "time",
    "invalidated",
    "expired",
    "applied",
  ])("rejects %s session/selection", async (mode) => {
    const { snapshot, session } = await fixture();
    if (mode === "duplicate") session.selectedCandidateIds.push(session.selectedCandidateIds[0]);
    if (mode === "unknown") session.selectedCandidateIds = ["missing"];
    if (mode === "non-applicable") session.selectedCandidateIds = [snapshot.preview.decisions[3].candidateId];
    if (mode === "shape") expect(() => selectReviewedCandidates(snapshot, [null as unknown as string])).toThrow();
    if (mode === "order") session.selectedCandidateIds.reverse();
    if (mode === "binding") session.profileVersion = "wrong";
    if (mode === "time") session.updatedAt = "2000-01-01T00:00:00Z";
    if (mode === "invalidated") snapshot.state = "invalidated";
    if (mode === "expired") snapshot.expiresAt = "2000-01-01T00:00:00Z";
    if (mode === "applied") session.state = "applied";
    if (mode !== "shape") expect(() => assertReviewSession(snapshot, session)).toThrow();
  });
  it("requires exact optimistic revision and bound applied receipt", async () => {
    const { snapshot, session } = await fixture();
    expect(() => assertSessionRevision(session, 1)).not.toThrow();
    for (const revision of [0, 2, Number.NaN, 1.5])
      expect(() => assertSessionRevision(session, revision)).toThrow("another page");
    session.state = "applied";
    session.appliedReceiptId = "receipt-one";
    snapshot.state = "applied";
    snapshot.appliedReceiptId = "receipt-one";
    expect(assertReviewSession(snapshot, session)).toHaveLength(3);
    snapshot.appliedReceiptId = "receipt-two";
    expect(() => assertReviewSession(snapshot, session)).toThrow();
  });
  it("rejects duplicate/oversized selection at the bounded pure API", async () => {
    const { snapshot, session } = await fixture();
    expect(() =>
      selectReviewedCandidates(snapshot, [session.selectedCandidateIds[0], session.selectedCandidateIds[0]]),
    ).toThrow("duplicate");
    expect(() => selectReviewedCandidates(snapshot, Array(10001).fill("missing"))).toThrow("invalid shape");
    snapshot.preview.decisions[1].candidateId = snapshot.preview.decisions[0].candidateId;
    expect(() => selectReviewedCandidates(snapshot, [])).toThrow("ambiguous");
  });
});

describe("reviewed handoff v1", () => {
  it("exports exact selected data/evidence/operations in preview order and is deterministic", async () => {
    const { snapshot, session } = await fixture();
    session.selectedCandidateIds = session.selectedCandidateIds.slice(0, 2);
    const before = structuredClone({ snapshot, session });
    const handoff = await buildReviewedHandoff(snapshot, session);
    expect(handoff.selectedPack.records.map((record) => record.operation)).toEqual(["enrich_missing_fields", "add"]);
    expect(handoff.selectedPack.records.map((record) => record.data)).toEqual(
      snapshot.preview.decisions.slice(0, 2).map((decision) => decision.normalizedData),
    );
    expect(handoff.selectedPack.records.map((record) => record.evidence)).toEqual(
      snapshot.preview.decisions.slice(0, 2).map((decision) => decision.evidence),
    );
    expect(handoff.selectedCandidateIds).toEqual(session.selectedCandidateIds);
    expect(handoff.selectedStudioIdentityKeys).toEqual(
      snapshot.preview.decisions.slice(0, 2).map((decision) => decision.identityKey),
    );
    expect(handoff.selectedFingerprints).toEqual(
      snapshot.preview.decisions.slice(0, 2).map((decision) => decision.fingerprint),
    );
    expect(handoff.source.verification).toBe("official");
    expect(await buildReviewedHandoff(snapshot, session)).toEqual(handoff);
    expect({ snapshot, session }).toEqual(before);
    expect(Object.isFrozen(handoff.selectedPack.records[0].data)).toBe(true);
    session.sessionRevision++;
    expect((await buildReviewedHandoff(snapshot, session)).handoffDigest).not.toBe(handoff.handoffDigest);
  });
  it.each([
    "targetRevision",
    "targetRecordId",
    "targetVersionToken",
    "targetAuthorization",
    "targetConfirmation",
    "targetReceipt",
    "targetVerificationApproval",
  ])("omits and rejects forbidden %s", async (field) => {
    const { snapshot, session } = await fixture();
    const handoff = await buildReviewedHandoff(snapshot, session);
    expect(handoff).not.toHaveProperty(field);
    expect(validateSchema(SCHEMA_IDS.reviewedHandoff, { ...handoff, [field]: "invented" })[0].keyword).toBe(
      "additionalProperties",
    );
  });
  it("keeps historical workspace revision without requiring current catalog state", async () => {
    const snapshot = structuredClone(historicalSnapshot);
    const session = createReviewSessionRecord(snapshot);
    const handoff = await buildReviewedHandoff(snapshot, session);
    expect(handoff.studioWorkspaceRevision).toBe(snapshot.preview.workspaceRevision);
    expect(handoff.selectedPack.target).toEqual(snapshot.preview.pack.target);
  });
  it.each(["preview", "fingerprint", "pack", "digest", "binding", "operation"])(
    "fails closed for altered %s",
    async (mode) => {
      const { snapshot, session } = await fixture();
      if (mode === "preview") {
        snapshot.preview.decisions[0].normalizedData.title = "Tampered";
        await expect(buildReviewedHandoff(snapshot, session)).rejects.toThrow("integrity");
        return;
      }
      const changed = structuredClone(await buildReviewedHandoff(snapshot, session));
      if (mode === "fingerprint") changed.selectedFingerprints[0] = "0".repeat(64);
      if (mode === "pack") changed.selectedPack.records[0].data.title = "Tampered";
      if (mode === "digest") changed.handoffDigest = "0".repeat(64);
      if (mode === "binding") changed.selectedPack.target.app = "wrong";
      if (mode === "operation") changed.selectedPack.records[0].operation = "alias";
      await expect(assertReviewedHandoffDigest(changed)).rejects.toThrow();
    },
  );
  it("validates all three positive contracts and rejects unknown fields independently", async () => {
    const { snapshot, session } = await fixture();
    const fixtures = [
      [SCHEMA_IDS.generationBrief, await buildGenerationBrief(profile, [])],
      [SCHEMA_IDS.reviewSession, session],
      [SCHEMA_IDS.reviewedHandoff, await buildReviewedHandoff(snapshot, session)],
    ] as const;
    for (const [id, value] of fixtures) {
      assertSchema(id, value);
      expect(validateSchema(id, { ...value, executable: "run()" })[0].keyword).toBe("additionalProperties");
    }
  });
});

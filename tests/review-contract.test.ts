import { describe, expect, it } from "vitest";
import { buildPreview } from "../src/core/preview";
import { getProfile } from "../src/core/profiles";
import {
  assertReceiptReplayMatchesRequest,
  buildApplyReceipt,
  createPersistedPreviewSnapshot,
  ReviewContractError,
  validateApplyByDigestRequest,
  type ApplyByDigestRequest,
} from "../src/core/review-contract";
import type { ImportBatch, InfusionPack } from "../src/core/types";

function pack(): InfusionPack {
  return {
    kind: "nw.infusion-pack",
    schemaVersion: "1.0",
    target: {
      app: "app-prompt-vault",
      profile: "prompt-vault-prompt",
      profileVersion: "1.0",
    },
    source: { kind: "manual", verification: "unverified" },
    records: [
      {
        recordType: "prompt",
        data: {
          namespace: "review-contract",
          slug: "one",
          title: "First prompt",
          body: "Create a bounded reusable result from the supplied structured inputs.",
        },
        evidence: [],
      },
      {
        recordType: "prompt",
        data: {
          namespace: "review-contract",
          slug: "two",
          title: "Second prompt",
          body: "Create a second bounded reusable result from the supplied structured inputs.",
        },
        evidence: [],
      },
    ],
  };
}

async function fixture() {
  const profile = getProfile("prompt-vault-prompt");
  const preview = await buildPreview(pack(), profile, [], 7);
  const snapshot = createPersistedPreviewSnapshot(preview, {
    persistedAt: "2026-09-08T00:00:00Z",
    expiresAt: "2026-10-08T00:00:00Z",
  });
  const selectedCandidateIds = [preview.decisions[0].candidateId];
  const request: ApplyByDigestRequest = {
    previewDigest: preview.digest,
    selectedCandidateIds,
    resolutionIds: [],
    expectedWorkspaceRevision: 7,
  };
  return { preview, snapshot, request };
}

function expectCode(action: () => unknown, code: string) {
  try {
    action();
    throw new Error(`Expected ${code}`);
  } catch (error) {
    expect(error).toBeInstanceOf(ReviewContractError);
    expect((error as ReviewContractError).code).toBe(code);
  }
}

/** Exercise non-expired selection and revision cases at a deterministic fixture time. */
function validateAtFixtureTime(
  snapshot: Parameters<typeof validateApplyByDigestRequest>[0],
  request: Parameters<typeof validateApplyByDigestRequest>[1],
) {
  return validateApplyByDigestRequest(snapshot, request, "2026-09-09T00:00:00Z");
}

describe("digest-addressed persisted review contract", () => {
  it("selects only persisted applicable candidate IDs without mutating the snapshot", async () => {
    const { snapshot, request } = await fixture();
    const before = structuredClone(snapshot);
    const selected = validateApplyByDigestRequest(snapshot, request, "2026-09-09T00:00:00Z");

    expect(selected).toHaveLength(1);
    expect(selected[0].candidateId).toBe(request.selectedCandidateIds[0]);
    expect(snapshot).toEqual(before);
  });

  it("rejects unknown, duplicate, and non-applicable candidate IDs", async () => {
    const { snapshot, request } = await fixture();

    expectCode(
      () => validateAtFixtureTime(snapshot, { ...request, selectedCandidateIds: ["candidate_missing"] }),
      "candidate_selection_unknown",
    );

    expectCode(
      () =>
        validateAtFixtureTime(snapshot, {
          ...request,
          selectedCandidateIds: [request.selectedCandidateIds[0], request.selectedCandidateIds[0]],
        }),
      "candidate_selection_duplicate",
    );

    const blocked = structuredClone(snapshot);
    blocked.preview.decisions[0].status = "conflict";
    expectCode(() => validateAtFixtureTime(blocked, request), "candidate_selection_not_applicable");
  });

  it("rejects altered, stale, expired, inactive, and resolution-bearing requests", async () => {
    const { snapshot, request } = await fixture();

    const altered = structuredClone(snapshot);
    altered.preview.digest = "0".repeat(64);
    expectCode(() => validateAtFixtureTime(altered, request), "persisted_preview_digest_mismatch");

    expectCode(
      () => validateAtFixtureTime(snapshot, { ...request, expectedWorkspaceRevision: 8 }),
      "persisted_preview_revision_mismatch",
    );

    expectCode(
      () => validateApplyByDigestRequest(snapshot, request, "2026-10-08T00:00:00Z"),
      "persisted_preview_expired",
    );

    const inactive = { ...snapshot, state: "applied" as const };
    expectCode(() => validateAtFixtureTime(inactive, request), "persisted_preview_not_active");

    expectCode(
      () => validateAtFixtureTime(snapshot, { ...request, resolutionIds: ["resolution_future"] }),
      "resolution_not_supported",
    );
  });

  it("builds an immutable apply receipt and permits only exact replay selection", async () => {
    const { snapshot, request } = await fixture();
    const batch: ImportBatch = {
      id: "batch-review-contract",
      previewDigest: snapshot.digest,
      profileId: snapshot.preview.profileId,
      profileVersion: snapshot.preview.profileVersion,
      source: snapshot.preview.pack.source,
      createdAt: snapshot.preview.createdAt,
      appliedAt: "2026-09-09T00:00:00Z",
      workspaceRevisionBefore: 7,
      workspaceRevisionAfter: 8,
      operations: [{ kind: "add", recordId: "record-one" }],
      addedCount: 1,
      enrichedCount: 0,
      skippedCount: 1,
    };

    const receipt = buildApplyReceipt(snapshot, request, batch, "receipt-review-contract");
    expect(receipt.previewDigest).toBe(snapshot.digest);
    expect(receipt.workspaceRevisionBefore).toBe(7);
    expect(receipt.workspaceRevisionAfter).toBe(8);
    expect(receipt.selectedCandidateIds).toEqual([...request.selectedCandidateIds].sort());
    expect(receipt.selectedIdentityKeys).toHaveLength(1);

    expect(() => assertReceiptReplayMatchesRequest(receipt, request)).not.toThrow();
    expectCode(
      () =>
        assertReceiptReplayMatchesRequest(receipt, {
          ...request,
          selectedCandidateIds: [...request.selectedCandidateIds, ...request.selectedCandidateIds],
        }),
      "candidate_selection_duplicate",
    );
    expectCode(
      () => assertReceiptReplayMatchesRequest(receipt, { ...request, resolutionIds: ["resolution_future"] }),
      "resolution_not_supported",
    );
    expectCode(
      () =>
        assertReceiptReplayMatchesRequest(receipt, {
          ...request,
          selectedCandidateIds: [snapshot.preview.decisions[1].candidateId],
        }),
      "applied_preview_selection_mismatch",
    );
  });
});

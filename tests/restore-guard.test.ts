import { describe, expect, it } from "vitest";
import { reviewStateGuard } from "../src/core/restore-guard";
import type { ReviewSession } from "../src/core/review-session";
import type { PersistedPreviewSnapshot, ApplyReceipt } from "../src/core/review-contract";

const session: ReviewSession = {
  kind: "nw.infusion-review-session",
  schemaVersion: "1.0",
  previewDigest: "a".repeat(64),
  previewId: "preview_1",
  profileId: "prompt-vault-prompt",
  profileVersion: "1.0",
  selectedCandidateIds: ["candidate_a"],
  createdAt: "2026-10-10T00:00:00Z",
  updatedAt: "2026-10-10T00:00:00Z",
  sessionRevision: 1,
  state: "active",
};
const preview = {
  digest: session.previewDigest,
  state: "active",
} as PersistedPreviewSnapshot;
const receipt = {
  id: "receipt_1",
  previewDigest: session.previewDigest,
  batchId: "batch_1",
} as ApplyReceipt;

describe("restore compare-and-swap review guard", () => {
  it("does not depend on IndexedDB store enumeration order", () => {
    const b = { ...preview, digest: "b".repeat(64) };
    const s = { ...session, previewDigest: b.digest };
    expect(reviewStateGuard([preview, b], [], [session, s])).toBe(reviewStateGuard([b, preview], [], [s, session]));
  });

  it("detects review-only selection changes without a catalog revision", () => {
    const original = reviewStateGuard([preview], [], [session]);
    const revised = { ...session, sessionRevision: 2, selectedCandidateIds: [] };
    expect(reviewStateGuard([preview], [], [revised])).not.toBe(original);
  });

  it("detects a newly persisted preview or a receipt", () => {
    const original = reviewStateGuard([preview], [], [session]);
    expect(reviewStateGuard([preview, { ...preview, digest: "b".repeat(64) }], [], [session])).not.toBe(original);
    expect(reviewStateGuard([preview], [receipt], [session])).not.toBe(original);
  });
});

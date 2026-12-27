import { stableStringify } from "./canonical";
import type { ApplyReceipt, PersistedPreviewSnapshot } from "./review-contract";
import type { ReviewSession } from "./review-session";

/**
 * Exact compare-and-swap material for review-only changes that do not advance
 * the catalog workspace revision. The string is deliberately not a hash:
 * restore compares the same bounded projection while its write transaction
 * owns all review stores, avoiding asynchronous crypto inside IndexedDB.
 */
export function reviewStateGuard(
  previews: readonly PersistedPreviewSnapshot[],
  receipts: readonly ApplyReceipt[],
  sessions: readonly ReviewSession[],
): string {
  const byDigest = (a: { digest: string }, b: { digest: string }) => a.digest.localeCompare(b.digest);
  return stableStringify({
    previews: previews
      .map((item) => ({
        digest: item.digest,
        state: item.state,
        appliedReceiptId: item.appliedReceiptId ?? null,
        expiresAt: item.expiresAt ?? null,
      }))
      .sort(byDigest),
    receipts: receipts
      .map((item) => ({
        digest: item.previewDigest,
        id: item.id,
        batchId: item.batchId,
      }))
      .sort(byDigest),
    sessions: sessions
      .map((item) => ({
        digest: item.previewDigest,
        sessionRevision: item.sessionRevision,
        state: item.state,
        selectedCandidateIds: item.selectedCandidateIds,
        updatedAt: item.updatedAt,
        appliedReceiptId: item.appliedReceiptId ?? null,
        lastHandoffDigest: item.lastHandoffDigest ?? null,
      }))
      .sort(byDigest),
  });
}

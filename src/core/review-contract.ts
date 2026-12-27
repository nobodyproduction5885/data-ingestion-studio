import type { CandidateDecision, ImportBatch, PreviewResult } from "./types";

export type PersistedPreviewState = "active" | "applied" | "invalidated";

export interface PersistedPreviewSnapshot {
  digest: string;
  preview: PreviewResult;
  persistedAt: string;
  expiresAt?: string;
  state: PersistedPreviewState;
  appliedReceiptId?: string;
}

export interface ApplyByDigestRequest {
  previewDigest: string;
  selectedCandidateIds: string[];
  resolutionIds: string[];
  expectedWorkspaceRevision: number;
}

export interface ApplyReceipt {
  id: string;
  previewDigest: string;
  previewId: string;
  profileId: string;
  profileVersion: string;
  workspaceRevisionBefore: number;
  workspaceRevisionAfter: number;
  selectedCandidateIds: string[];
  selectedIdentityKeys: string[];
  batchId: string;
  appliedAt: string;
}

export type ReviewContractErrorCode =
  | "persisted_preview_digest_mismatch"
  | "persisted_preview_not_active"
  | "persisted_preview_expired"
  | "persisted_preview_revision_mismatch"
  | "candidate_selection_empty"
  | "candidate_selection_duplicate"
  | "candidate_selection_unknown"
  | "candidate_selection_not_applicable"
  | "resolution_not_supported"
  | "applied_preview_selection_mismatch";

export class ReviewContractError extends Error {
  readonly code: ReviewContractErrorCode;

  constructor(code: ReviewContractErrorCode, message: string) {
    super(message);
    this.name = "ReviewContractError";
    this.code = code;
  }
}

const APPLICABLE_STATUSES = new Set<CandidateDecision["status"]>(["new", "enrich_existing"]);

function sortedUnique(values: string[]): string[] {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right));
}

function sameStringSet(left: string[], right: string[]): boolean {
  const normalizedLeft = sortedUnique(left);
  const normalizedRight = sortedUnique(right);
  return (
    normalizedLeft.length === normalizedRight.length &&
    normalizedLeft.every((value, index) => value === normalizedRight[index])
  );
}

export function createPersistedPreviewSnapshot(
  preview: PreviewResult,
  options: { persistedAt?: string; expiresAt?: string } = {},
): PersistedPreviewSnapshot {
  return {
    digest: preview.digest,
    preview: structuredClone(preview),
    persistedAt: options.persistedAt ?? new Date().toISOString(),
    expiresAt: options.expiresAt,
    state: "active",
  };
}

function validateSelectionShape(request: ApplyByDigestRequest): void {
  if (request.resolutionIds.length > 0) {
    throw new ReviewContractError(
      "resolution_not_supported",
      "Manual resolution IDs are reserved for the durable review-session contract and are not supported yet.",
    );
  }

  if (request.selectedCandidateIds.length === 0) {
    throw new ReviewContractError("candidate_selection_empty", "At least one candidate must be selected for apply.");
  }

  if (new Set(request.selectedCandidateIds).size !== request.selectedCandidateIds.length) {
    throw new ReviewContractError(
      "candidate_selection_duplicate",
      "Candidate selection contains a duplicate candidate ID.",
    );
  }
}

export function validateApplyByDigestRequest(
  snapshot: PersistedPreviewSnapshot,
  request: ApplyByDigestRequest,
  now = new Date().toISOString(),
): CandidateDecision[] {
  if (snapshot.digest !== request.previewDigest || snapshot.preview.digest !== snapshot.digest) {
    throw new ReviewContractError(
      "persisted_preview_digest_mismatch",
      "Persisted preview digest does not match the requested digest.",
    );
  }

  if (snapshot.state !== "active") {
    throw new ReviewContractError(
      "persisted_preview_not_active",
      `Persisted preview is ${snapshot.state}; only active previews may be applied.`,
    );
  }

  if (snapshot.expiresAt !== undefined) {
    const expiresAt = Date.parse(snapshot.expiresAt);
    const current = Date.parse(now);
    if (!Number.isFinite(expiresAt) || !Number.isFinite(current) || current >= expiresAt) {
      throw new ReviewContractError("persisted_preview_expired", "Persisted preview has expired.");
    }
  }

  if (
    request.expectedWorkspaceRevision !== snapshot.preview.workspaceRevision ||
    request.expectedWorkspaceRevision < 0
  ) {
    throw new ReviewContractError(
      "persisted_preview_revision_mismatch",
      `Apply expected workspace revision ${request.expectedWorkspaceRevision}, but the persisted preview targets revision ${snapshot.preview.workspaceRevision}.`,
    );
  }

  validateSelectionShape(request);

  const byId = new Map(snapshot.preview.decisions.map((decision) => [decision.candidateId, decision]));
  const selected = request.selectedCandidateIds.map((candidateId) => {
    const decision = byId.get(candidateId);
    if (!decision) {
      throw new ReviewContractError(
        "candidate_selection_unknown",
        `Candidate ${candidateId} does not exist in the persisted preview.`,
      );
    }
    if (!APPLICABLE_STATUSES.has(decision.status)) {
      throw new ReviewContractError(
        "candidate_selection_not_applicable",
        `Candidate ${candidateId} is ${decision.status} and cannot be applied by the generic catalog path.`,
      );
    }
    return decision;
  });

  return selected.map((decision) => structuredClone(decision));
}

export function buildApplyReceipt(
  snapshot: PersistedPreviewSnapshot,
  request: ApplyByDigestRequest,
  batch: ImportBatch,
  receiptId: string,
): ApplyReceipt {
  const selected = validateApplyByDigestRequest(snapshot, request, batch.appliedAt);
  return {
    id: receiptId,
    previewDigest: snapshot.digest,
    previewId: snapshot.preview.id,
    profileId: snapshot.preview.profileId,
    profileVersion: snapshot.preview.profileVersion,
    workspaceRevisionBefore: batch.workspaceRevisionBefore,
    workspaceRevisionAfter: batch.workspaceRevisionAfter,
    selectedCandidateIds: sortedUnique(request.selectedCandidateIds),
    selectedIdentityKeys: sortedUnique(selected.map((decision) => decision.identityKey)),
    batchId: batch.id,
    appliedAt: batch.appliedAt,
  };
}

export function assertReceiptReplayMatchesRequest(receipt: ApplyReceipt, request: ApplyByDigestRequest): void {
  validateSelectionShape(request);
  if (
    receipt.previewDigest !== request.previewDigest ||
    receipt.workspaceRevisionBefore !== request.expectedWorkspaceRevision ||
    !sameStringSet(receipt.selectedCandidateIds, request.selectedCandidateIds)
  ) {
    throw new ReviewContractError(
      "applied_preview_selection_mismatch",
      "Applied preview already has a receipt for a different digest, workspace revision, or candidate selection.",
    );
  }
}

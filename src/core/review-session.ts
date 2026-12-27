import { stableStringify } from "./canonical";
import { assertSchema, SCHEMA_IDS } from "./schema-validation";
import { ReviewContractError, type PersistedPreviewSnapshot } from "./review-contract";
import type { CandidateDecision, PreviewResult } from "./types";

export interface ReviewSession {
  kind: "nw.infusion-review-session";
  schemaVersion: "1.0";
  previewDigest: string;
  previewId: string;
  profileId: string;
  profileVersion: string;
  selectedCandidateIds: string[];
  createdAt: string;
  updatedAt: string;
  sessionRevision: number;
  state: "active" | "applied";
  appliedReceiptId?: string;
  lastHandoffDigest?: string;
}

export class ReviewSessionError extends Error {
  constructor(
    readonly code: "review_session_invalid" | "review_session_revision_mismatch" | "review_session_not_active",
    message: string,
  ) {
    super(message);
    this.name = "ReviewSessionError";
  }
}

export function assertReviewSelectionShape(ids: string[]): void {
  if (!Array.isArray(ids) || ids.length > 10000 || ids.some((id) => typeof id !== "string" || !id || id.length > 200)) {
    throw new ReviewSessionError("review_session_invalid", "Review selection has an invalid shape.");
  }
}

export function selectReviewedCandidates(
  snapshot: PersistedPreviewSnapshot,
  ids: string[],
  requireNonempty = false,
): CandidateDecision[] {
  assertReviewSelectionShape(ids);
  if (requireNonempty && !ids.length)
    throw new ReviewContractError("candidate_selection_empty", "Select at least one candidate before export or apply.");
  if (new Set(ids).size !== ids.length)
    throw new ReviewContractError("candidate_selection_duplicate", "Review selection contains duplicate IDs.");
  const byId = new Map(snapshot.preview.decisions.map((decision) => [decision.candidateId, decision]));
  if (byId.size !== snapshot.preview.decisions.length)
    throw new ReviewSessionError("review_session_invalid", "Persisted preview candidate IDs are ambiguous.");
  for (const id of ids) {
    const decision = byId.get(id);
    if (!decision)
      throw new ReviewContractError(
        "candidate_selection_unknown",
        "Selected candidate does not exist in the persisted preview.",
      );
    if (decision.status !== "new" && decision.status !== "enrich_existing")
      throw new ReviewContractError(
        "candidate_selection_not_applicable",
        "Only new and missing-field enrichment candidates can be selected.",
      );
  }
  const selected = new Set(ids);
  return snapshot.preview.decisions
    .filter((decision) => selected.has(decision.candidateId))
    .map((decision) => structuredClone(decision));
}

export function assertReviewSession(snapshot: PersistedPreviewSnapshot, session: ReviewSession): CandidateDecision[] {
  assertSchema(SCHEMA_IDS.persistedPreview, snapshot);
  assertSchema(SCHEMA_IDS.reviewSession, session);
  const preview = snapshot.preview;
  if (
    snapshot.digest !== preview.digest ||
    session.previewDigest !== snapshot.digest ||
    session.previewId !== preview.id ||
    session.profileId !== preview.profileId ||
    session.profileVersion !== preview.profileVersion ||
    Date.parse(session.createdAt) > Date.parse(session.updatedAt) ||
    snapshot.state === "invalidated" ||
    (session.state === "applied"
      ? snapshot.state !== "applied" || snapshot.appliedReceiptId !== session.appliedReceiptId
      : snapshot.state !== "active")
  ) {
    throw new ReviewSessionError(
      "review_session_invalid",
      "Saved review does not match its immutable preview. Discard the session and rebuild the review.",
    );
  }
  if (session.state === "active" && snapshot.expiresAt && Date.now() >= Date.parse(snapshot.expiresAt)) {
    throw new ReviewContractError(
      "persisted_preview_expired",
      "Saved review preview has expired. Discard the session and rebuild.",
    );
  }
  const selected = selectReviewedCandidates(snapshot, session.selectedCandidateIds);
  if (
    stableStringify(selected.map((decision) => decision.candidateId)) !== stableStringify(session.selectedCandidateIds)
  ) {
    throw new ReviewSessionError("review_session_invalid", "Saved selection is not in immutable preview order.");
  }
  return selected;
}

export function assertSessionRevision(session: ReviewSession, expected: number): void {
  if (!Number.isSafeInteger(expected) || expected !== session.sessionRevision) {
    throw new ReviewSessionError(
      "review_session_revision_mismatch",
      "Saved review changed in another page. Resume review to load the newest selection.",
    );
  }
}

export function createReviewSessionRecord(
  snapshot: PersistedPreviewSnapshot,
  now = new Date().toISOString(),
): ReviewSession {
  const session: ReviewSession = {
    kind: "nw.infusion-review-session",
    schemaVersion: "1.0",
    previewDigest: snapshot.digest,
    previewId: snapshot.preview.id,
    profileId: snapshot.preview.profileId,
    profileVersion: snapshot.preview.profileVersion,
    selectedCandidateIds: snapshot.preview.decisions
      .filter((decision) => decision.selected)
      .map((decision) => decision.candidateId),
    createdAt: now,
    updatedAt: now,
    sessionRevision: 1,
    state: "active",
  };
  assertReviewSession(snapshot, session);
  return session;
}

export function renderReviewSession(snapshot: PersistedPreviewSnapshot, session: ReviewSession): PreviewResult {
  assertReviewSession(snapshot, session);
  const selected = new Set(session.selectedCandidateIds);
  const preview = structuredClone(snapshot.preview);
  for (const decision of preview.decisions) decision.selected = selected.has(decision.candidateId);
  preview.summary.selected = session.selectedCandidateIds.length;
  return preview;
}

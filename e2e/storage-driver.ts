// Test-only entry, bundled in memory by preview-server.mjs. Never imported by
// src or emitted into dist. Exercises production APIs for requests the UI cannot
// express; it has no raw IndexedDB writes or alternative mutation implementation.
export { applyByDigest, persistPreview, listCatalog, getWorkspaceMeta } from "../src/storage/db";
export { buildPreview } from "../src/core/preview";
export { getProfile } from "../src/core/profiles";
export {
  createReviewSession,
  getReviewSession,
  listActiveReviewSessions,
  resumeReviewSession,
  updateReviewSelection,
  discardReviewSession,
  exportReviewedHandoff,
  applyReviewSession,
} from "../src/storage/db";
export { assertGenerationBriefDigest } from "../src/core/generation-brief";
export { assertReviewedHandoffDigest } from "../src/core/reviewed-handoff";

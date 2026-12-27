import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import {
  canonicalizeRecord,
  buildIdentityKey,
  displayNameFor,
  randomId,
  sha256Hex,
  stableStringify,
} from "../core/canonical";
import { validateWorkspaceBackup } from "../core/backup";
import { buildWorkspaceBackupV2, type WorkspaceBackupV2 } from "../core/backup-v2";
import { reviewStateGuard } from "../core/restore-guard";
import { assertTextByteLimit, MAX_WORKSPACE_BACKUP_BYTES } from "../core/limits";
import { prepareMissingFieldEnrichment } from "../core/enrichment";
import { assertPreviewDigest } from "../core/preview";
import { getProfile } from "../core/profiles";
import { assertSchema, SCHEMA_IDS } from "../core/schema-validation";
import {
  assertReceiptReplayMatchesRequest,
  buildApplyReceipt,
  createPersistedPreviewSnapshot,
  ReviewContractError,
  validateApplyByDigestRequest,
  type ApplyByDigestRequest,
  type ApplyReceipt,
  type PersistedPreviewSnapshot,
} from "../core/review-contract";
import { catalogVerificationAfterCandidateImport } from "../core/trust";
import {
  assertReviewSession,
  assertReviewSelectionShape,
  assertSessionRevision,
  createReviewSessionRecord,
  renderReviewSession,
  ReviewSessionError,
  selectReviewedCandidates,
  type ReviewSession,
} from "../core/review-session";
import { buildReviewedHandoff, type ReviewedHandoff } from "../core/reviewed-handoff";
import { scanForSensitiveData } from "../core/security";
import type {
  CatalogRecord,
  ImportBatch,
  PreviewResult,
  SourceEvidence,
  VerificationLevel,
  WorkspaceMeta,
} from "../core/types";

export type { WorkspaceExport } from "../core/types";
export type { WorkspaceBackup } from "../core/backup-v2";

interface StudioDatabase extends DBSchema {
  catalog: {
    key: string;
    value: CatalogRecord;
    indexes: { "by-profile": string; "by-identity": string; "by-batch": string };
  };
  batches: {
    key: string;
    value: ImportBatch;
    indexes: { "by-applied-at": string };
  };
  previews: {
    key: string;
    value: PersistedPreviewSnapshot;
  };
  receipts: {
    key: string;
    value: ApplyReceipt;
  };
  reviewSessions: {
    key: string;
    value: ReviewSession;
    indexes: { "by-profile": string; "by-updated-at": string; "by-state": string };
  };
  meta: {
    key: string;
    value: WorkspaceMeta;
  };
}

type PreparedApplyOperation =
  { kind: "add"; record: CatalogRecord } | { kind: "update"; before: CatalogRecord; after: CatalogRecord };

const DATABASE_NAME = "nw-llm-data-infusion-studio";
const DATABASE_VERSION = 3;
const WORKSPACE_STORES = ["catalog", "batches", "meta", "previews", "receipts", "reviewSessions"] as const;
let databasePromise: Promise<IDBPDatabase<StudioDatabase>> | undefined;

function database(): Promise<IDBPDatabase<StudioDatabase>> {
  if (!databasePromise) {
    databasePromise = openDB<StudioDatabase>(DATABASE_NAME, DATABASE_VERSION, {
      upgrade(db, oldVersion) {
        if (oldVersion < 1) {
          const catalog = db.createObjectStore("catalog", { keyPath: "id" });
          catalog.createIndex("by-profile", "profileId");
          catalog.createIndex("by-identity", "identityKey");
          catalog.createIndex("by-batch", "batchId");
          const batches = db.createObjectStore("batches", { keyPath: "id" });
          batches.createIndex("by-applied-at", "appliedAt");
          db.createObjectStore("meta", { keyPath: "key" });
        }
        if (oldVersion < 2) {
          db.createObjectStore("previews", { keyPath: "digest" });
          db.createObjectStore("receipts", { keyPath: "previewDigest" });
        }
        if (oldVersion < 3) {
          const sessions = db.createObjectStore("reviewSessions", { keyPath: "previewDigest" });
          sessions.createIndex("by-profile", "profileId");
          sessions.createIndex("by-updated-at", "updatedAt");
          sessions.createIndex("by-state", "state");
        }
      },
    });
  }
  return databasePromise;
}

async function abortAfterFailure(transaction: { abort(): void; done: Promise<unknown> }): Promise<void> {
  // This helper is used only after a caught operation failure, which the caller rethrows.
  // Observe completion before aborting so its secondary rejection cannot leak.
  const settled = transaction.done.catch(() => undefined);
  try {
    transaction.abort();
  } catch {
    // The transaction may already be complete or aborted. Preserve the original error.
  }
  await settled;
}

function nextRevision(...revisions: Array<number | undefined>): number {
  return Math.max(0, ...revisions.filter((revision): revision is number => revision !== undefined)) + 1;
}

function timestampAtOrAfter(...timestamps: Array<string | undefined>): string {
  const floor = Math.max(
    Date.now(),
    ...timestamps
      .map((timestamp) => (timestamp ? Date.parse(timestamp) : Number.NaN))
      .filter((timestamp) => Number.isFinite(timestamp)),
  );
  return new Date(floor).toISOString();
}

async function ensureMeta(): Promise<WorkspaceMeta> {
  const db = await database();
  const tx = db.transaction("meta", "readwrite");
  try {
    const store = tx.objectStore("meta");
    const existing = await store.get("workspace");
    if (existing) {
      await tx.done;
      return existing;
    }
    const now = new Date().toISOString();
    const meta: WorkspaceMeta = { key: "workspace", revision: 0, createdAt: now, updatedAt: now, seeded: false };
    await store.add(meta);
    await tx.done;
    return meta;
  } catch (error) {
    await abortAfterFailure(tx);
    throw error;
  }
}

async function makeCatalogRecord(
  profileId: string,
  data: Record<string, unknown>,
  evidence: SourceEvidence[] = [],
  options: {
    id?: string;
    batchId?: string;
    sample?: boolean;
    verification?: VerificationLevel;
    timestamp?: string;
  } = {},
): Promise<CatalogRecord> {
  const profile = getProfile(profileId);
  const normalized = canonicalizeRecord(data, profile);
  const timestamp = options.timestamp ?? new Date().toISOString();
  return {
    id: options.id ?? randomId("record"),
    profileId,
    profileVersion: profile.version,
    recordType: profile.recordType,
    identityKey: buildIdentityKey(normalized, profile),
    displayName: displayNameFor(normalized, profile),
    data: normalized,
    evidence,
    fingerprint: await sha256Hex(stableStringify(normalized)),
    verification: options.verification ?? "unverified",
    createdAt: timestamp,
    updatedAt: timestamp,
    batchId: options.batchId,
    sample: options.sample,
  };
}

const DEMO_RECORDS: Array<{ profileId: string; data: Record<string, unknown>; evidence?: SourceEvidence[] }> = [
  {
    profileId: "texas-species-reference",
    data: {
      scientificName: "Lynx rufus",
      commonName: "Bobcat",
      alternateNames: ["Red lynx"],
      taxonomicClass: "Mammalia",
      taxonomicOrder: "Carnivora",
      taxonomicFamily: "Felidae",
      habitatTags: ["woodland"],
      texasRegions: ["Piney Woods"],
      description: "A medium-sized native felid found across a broad range of Texas habitats.",
      externalIds: { itis: "180581" },
    },
    evidence: [{ provider: "Demo data", note: "Illustrative local seed record; verify before real use." }],
  },
  {
    profileId: "prompt-vault-prompt",
    data: {
      namespace: "data-infusion",
      slug: "generate-reference-pack",
      title: "Generate a Reference Infusion Pack",
      body: "Generate records that conform exactly to the supplied profile. Omit unknown fields, use null instead of guessing, and include source evidence for volatile facts.",
      category: "Data Infusion",
      tags: ["schema", "reference-data"],
      variables: [{ name: "profile_schema", required: true }],
      semanticVersion: "1.0.0",
    },
  },
  {
    profileId: "true-false-assessment-question",
    data: {
      packId: "project-health",
      packVersion: "1.0.0",
      questionId: "purpose-outcome-clear",
      prompt: "The intended outcome of this project is stated clearly.",
      primaryMeasureId: "project-purpose-clarity",
      truePoints: 2,
      falsePoints: -2,
      contributionRationale: "A stated outcome provides direct evidence of project purpose clarity.",
      tags: ["project", "purpose"],
      temporalClass: "current-state",
      limitations: "This measures stated clarity, not whether the project outcome is strategically correct.",
    },
  },
  {
    profileId: "ontology-term",
    data: {
      namespace: "finance.corporate",
      term: "working capital",
      aliases: ["net working capital"],
      definition: "Current operating assets less current operating liabilities.",
      categories: ["liquidity", "operations"],
      relationships: [
        { type: "related_to", targetNamespace: "finance.corporate", targetTerm: "cash conversion cycle" },
      ],
      language: "en",
    },
  },
  {
    profileId: "planner-template",
    data: {
      namespace: "software-delivery",
      templateId: "release-readiness",
      version: "1.0.0",
      title: "Release Readiness",
      description: "A reusable local checklist for validating a release candidate.",
      buckets: [
        { id: "quality", title: "Quality" },
        { id: "security", title: "Security" },
      ],
      tasks: [
        { id: "run-tests", bucketId: "quality", title: "Run the complete test suite", dependsOn: [] },
        { id: "scan-secrets", bucketId: "security", title: "Run a full-history secrets scan", dependsOn: [] },
      ],
      labels: ["release", "validation"],
    },
  },
];

async function prepareDemoRecords(timestamp: string): Promise<CatalogRecord[]> {
  return Promise.all(
    DEMO_RECORDS.map((demo) =>
      makeCatalogRecord(demo.profileId, demo.data, demo.evidence ?? [], {
        batchId: "demo_seed",
        sample: true,
        verification: "unverified",
        timestamp,
      }),
    ),
  );
}

export async function initializeWorkspace(): Promise<WorkspaceMeta> {
  const db = await database();
  const observed = await db.get("meta", "workspace");
  if (observed?.seeded) return observed;

  // Web Crypto promises must complete before opening the write transaction;
  // awaiting unrelated async work inside IndexedDB can make the transaction inactive.
  const now = new Date().toISOString();
  const demoRecords = await prepareDemoRecords(now);
  const tx = db.transaction(["catalog", "meta"], "readwrite");
  try {
    const catalogStore = tx.objectStore("catalog");
    const metaStore = tx.objectStore("meta");
    const current = await metaStore.get("workspace");
    if (current?.seeded) {
      await tx.done;
      return current;
    }
    const base: WorkspaceMeta = current ?? {
      key: "workspace",
      revision: 0,
      createdAt: now,
      updatedAt: now,
      seeded: false,
    };
    for (const record of demoRecords) await catalogStore.put(record);
    const seeded: WorkspaceMeta = {
      ...base,
      revision: nextRevision(base.revision),
      updatedAt: timestampAtOrAfter(base.updatedAt, now),
      seeded: true,
    };
    await metaStore.put(seeded);
    await tx.done;
    return seeded;
  } catch (error) {
    await abortAfterFailure(tx);
    throw error;
  }
}

export async function getWorkspaceMeta(): Promise<WorkspaceMeta> {
  return ensureMeta();
}

export async function listCatalog(profileId?: string): Promise<CatalogRecord[]> {
  const db = await database();
  const records: CatalogRecord[] = profileId
    ? await db.getAllFromIndex("catalog", "by-profile", profileId)
    : await db.getAll("catalog");
  return records.sort((left, right) => left.displayName.localeCompare(right.displayName));
}

export async function listBatches(): Promise<ImportBatch[]> {
  const db = await database();
  const batches: ImportBatch[] = await db.getAll("batches");
  return batches.sort((left, right) => right.appliedAt.localeCompare(left.appliedAt));
}

function requirePreview(snapshot: PersistedPreviewSnapshot | undefined): PersistedPreviewSnapshot {
  if (!snapshot) {
    throw new ReviewContractError(
      "persisted_preview_not_active",
      "Persisted preview was not found. Regenerate the preview before applying records.",
    );
  }
  assertSchema(SCHEMA_IDS.persistedPreview, snapshot);
  return snapshot;
}

async function verifyPersistedPreview(snapshot: PersistedPreviewSnapshot, digest: string): Promise<void> {
  if (snapshot.digest !== digest || snapshot.preview.digest !== digest) {
    throw new ReviewContractError(
      "persisted_preview_digest_mismatch",
      "Persisted preview digest does not match the requested digest.",
    );
  }
  try {
    await assertPreviewDigest(snapshot.preview);
  } catch {
    throw new ReviewContractError(
      "persisted_preview_digest_mismatch",
      "Persisted preview integrity verification failed. Regenerate the preview before applying records.",
    );
  }
}

function immutableReviewMaterial(snapshot: PersistedPreviewSnapshot): string {
  return stableStringify({
    digest: snapshot.digest,
    preview: snapshot.preview,
    persistedAt: snapshot.persistedAt,
    expiresAt: snapshot.expiresAt,
  });
}

export async function persistPreview(
  preview: PreviewResult,
  options: { expiresAt?: string } = {},
): Promise<PersistedPreviewSnapshot> {
  // Clone synchronously, before the first await: the caller never owns the verified payload.
  const snapshot = createPersistedPreviewSnapshot(preview, options);
  assertSchema(SCHEMA_IDS.persistedPreview, snapshot);
  await verifyPersistedPreview(snapshot, snapshot.digest);
  const db = await database();
  const tx = db.transaction(["meta", "previews"], "readwrite");
  try {
    const store = tx.objectStore("previews");
    const existing = await store.get(snapshot.digest);
    if (existing) {
      requirePreview(existing);
      if (
        stableStringify(existing.preview) !== stableStringify(snapshot.preview) ||
        existing.expiresAt !== snapshot.expiresAt
      ) {
        throw new ReviewContractError(
          "persisted_preview_digest_mismatch",
          "A different persisted snapshot already owns this preview digest. Regenerate the preview.",
        );
      }
      await tx.done;
      return existing;
    }
    const meta = await tx.objectStore("meta").get("workspace");
    if (!meta || meta.revision !== snapshot.preview.workspaceRevision) {
      throw new ReviewContractError(
        "persisted_preview_revision_mismatch",
        "Workspace changed before the preview could be persisted. Refresh and rebuild the preview.",
      );
    }
    await store.add(snapshot);
    await tx.done;
    return snapshot;
  } catch (error) {
    await abortAfterFailure(tx);
    throw error;
  }
}

function requireSession(session: ReviewSession | undefined): ReviewSession {
  if (!session)
    throw new ReviewSessionError("review_session_not_active", "Saved review was not found. Build a new review.");
  assertSchema(SCHEMA_IDS.reviewSession, session);
  return session;
}

async function readReview(digest: string) {
  const db = await database();
  const tx = db.transaction(["previews", "reviewSessions"], "readonly");
  try {
    const [snapshot, session] = await Promise.all([
      tx.objectStore("previews").get(digest),
      tx.objectStore("reviewSessions").get(digest),
    ]);
    await tx.done;
    const trusted = requirePreview(snapshot);
    await verifyPersistedPreview(trusted, digest);
    if (session) assertReviewSession(trusted, session);
    return { snapshot: trusted, session };
  } catch (error) {
    await abortAfterFailure(tx);
    throw error;
  }
}

export async function createReviewSession(previewDigest: string): Promise<ReviewSession> {
  const observed = await readReview(previewDigest);
  if (observed.session) return observed.session;
  const session = createReviewSessionRecord(observed.snapshot);
  const db = await database();
  const tx = db.transaction(["previews", "reviewSessions"], "readwrite");
  try {
    const snapshot = requirePreview(await tx.objectStore("previews").get(previewDigest));
    if (stableStringify(snapshot) !== stableStringify(observed.snapshot))
      throw new ReviewSessionError("review_session_invalid", "Preview changed while saving the review.");
    const store = tx.objectStore("reviewSessions");
    const existing = await store.get(previewDigest);
    if (existing) {
      assertReviewSession(snapshot, existing);
      await tx.done;
      return existing;
    }
    if ((await store.count()) >= 200)
      throw new ReviewSessionError(
        "review_session_invalid",
        "Saved review limit reached. Discard a saved session before creating another.",
      );
    await store.add(session);
    await tx.done;
    return session;
  } catch (error) {
    await abortAfterFailure(tx);
    throw error;
  }
}

export async function getReviewSession(previewDigest: string): Promise<ReviewSession | undefined> {
  return (await readReview(previewDigest)).session;
}

export async function resumeReviewSession(previewDigest: string) {
  const { snapshot, session: stored } = await readReview(previewDigest);
  const session = requireSession(stored);
  if (session.state !== "active")
    throw new ReviewSessionError("review_session_not_active", "This saved review has already been applied to Studio.");
  return { snapshot, session, preview: renderReviewSession(snapshot, session) };
}

export interface SavedReview {
  previewDigest: string;
  session?: ReviewSession;
  total?: number;
  sourceName?: string;
  error?: string;
}

// Keep corrupt records visible and discardable; never silently delete or render their data.
export async function inspectSavedReviews(): Promise<SavedReview[]> {
  const db = await database();
  const tx = db.transaction(["previews", "reviewSessions"], "readonly");
  let observed;
  try {
    const sessions = await tx.objectStore("reviewSessions").getAll(undefined, 200);
    const keys = await tx.objectStore("reviewSessions").getAllKeys(undefined, 200);
    const snapshots = await Promise.all(keys.map((key) => tx.objectStore("previews").get(key)));
    await tx.done;
    observed = { sessions, keys, snapshots };
  } catch (error) {
    await abortAfterFailure(tx);
    throw error;
  }
  const { sessions, keys, snapshots } = observed;
  return (
    await Promise.all(
      sessions.map(async (session, index): Promise<SavedReview | undefined> => {
        const previewDigest = keys[index];
        try {
          const snapshot = requirePreview(snapshots[index]);
          await verifyPersistedPreview(snapshot, previewDigest);
          assertReviewSession(snapshot, session);
          return {
            previewDigest,
            session,
            total: snapshot.preview.decisions.length,
            sourceName: scanForSensitiveData(snapshot.preview.pack.source, "source").length
              ? snapshot.preview.pack.source.kind
              : (snapshot.preview.pack.source.sourceName ?? snapshot.preview.pack.source.kind),
          };
        } catch {
          return {
            previewDigest,
            error: "Saved review is corrupt or unavailable. Discard its session and build a new review.",
          };
        }
      }),
    )
  )
    .filter((review): review is SavedReview => review !== undefined)
    .sort((a, b) => (b.session?.updatedAt ?? "").localeCompare(a.session?.updatedAt ?? ""));
}

export async function listActiveReviewSessions(profileId?: string): Promise<ReviewSession[]> {
  const reviews = await inspectSavedReviews();
  if (reviews.some((review) => review.error))
    throw new ReviewSessionError(
      "review_session_invalid",
      "A saved review is corrupt. Discard the affected session and rebuild.",
    );
  return reviews.flatMap((review) =>
    review.session?.state === "active" && (!profileId || review.session.profileId === profileId)
      ? [review.session]
      : [],
  );
}

export async function updateReviewSelection(
  previewDigest: string,
  selectedCandidateIds: string[],
  expectedSessionRevision: number,
): Promise<ReviewSession> {
  assertReviewSelectionShape(selectedCandidateIds);
  const ids = structuredClone(selectedCandidateIds);
  const observed = await readReview(previewDigest);
  const session = requireSession(observed.session);
  assertSessionRevision(session, expectedSessionRevision);
  if (session.state !== "active")
    throw new ReviewSessionError("review_session_not_active", "Applied reviews cannot change selection.");
  const selected = selectReviewedCandidates(observed.snapshot, ids).map((decision) => decision.candidateId);
  const next: ReviewSession = {
    ...session,
    selectedCandidateIds: selected,
    sessionRevision: session.sessionRevision + 1,
    updatedAt: timestampAtOrAfter(session.updatedAt),
  };
  // A previous exported digest describes the old revision, not this selection.
  delete next.lastHandoffDigest;
  assertReviewSession(observed.snapshot, next);
  const db = await database();
  const tx = db.transaction(["previews", "reviewSessions"], "readwrite");
  try {
    const currentSnapshot = requirePreview(await tx.objectStore("previews").get(previewDigest));
    const current = requireSession(await tx.objectStore("reviewSessions").get(previewDigest));
    assertReviewSession(currentSnapshot, current);
    assertSessionRevision(current, expectedSessionRevision);
    if (
      stableStringify(currentSnapshot) !== stableStringify(observed.snapshot) ||
      stableStringify(current) !== stableStringify(session)
    )
      throw new ReviewSessionError(
        "review_session_invalid",
        "Saved review changed while updating selection. Resume it again.",
      );
    await tx.objectStore("reviewSessions").put(next);
    await tx.done;
    return next;
  } catch (error) {
    await abortAfterFailure(tx);
    throw error;
  }
}

export async function discardReviewSession(previewDigest: string): Promise<void> {
  const db = await database();
  await db.delete("reviewSessions", previewDigest);
}

export async function exportReviewedHandoff(
  previewDigest: string,
  expectedSessionRevision: number,
): Promise<ReviewedHandoff> {
  const { snapshot, session: stored } = await readReview(previewDigest);
  const session = requireSession(stored);
  assertSessionRevision(session, expectedSessionRevision);
  // Export is read-only. It deliberately binds the original Studio revision,
  // even when the current catalog has advanced; target authorization is later.
  return buildReviewedHandoff(snapshot, session);
}

export async function applyReviewSession(
  previewDigest: string,
  expectedSessionRevision: number,
): Promise<ApplyByDigestResult> {
  const { snapshot, session: stored } = await readReview(previewDigest);
  const session = requireSession(stored);
  if (session.state === "active") assertSessionRevision(session, expectedSessionRevision);
  return applyByDigest(
    {
      previewDigest,
      selectedCandidateIds: session.selectedCandidateIds,
      resolutionIds: [],
      expectedWorkspaceRevision: snapshot.preview.workspaceRevision,
    },
    expectedSessionRevision,
  );
}

export interface ApplyByDigestResult {
  batch: ImportBatch;
  receipt: ApplyReceipt;
}

function replayResult(
  snapshot: PersistedPreviewSnapshot,
  receipt: ApplyReceipt,
  batch: ImportBatch | undefined,
  request: ApplyByDigestRequest,
): ApplyByDigestResult {
  assertReceiptReplayMatchesRequest(receipt, request);
  if (
    snapshot.state !== "applied" ||
    snapshot.appliedReceiptId !== receipt.id ||
    !batch ||
    batch.previewDigest !== snapshot.digest ||
    receipt.previewId !== snapshot.preview.id ||
    receipt.profileId !== snapshot.preview.profileId ||
    receipt.profileVersion !== snapshot.preview.profileVersion ||
    receipt.workspaceRevisionBefore !== snapshot.preview.workspaceRevision ||
    receipt.workspaceRevisionBefore !== batch.workspaceRevisionBefore ||
    receipt.workspaceRevisionAfter !== batch.workspaceRevisionAfter ||
    receipt.appliedAt !== batch.appliedAt
  ) {
    throw new ReviewContractError(
      "persisted_preview_not_active",
      "Persisted preview, receipt, and batch are inconsistent. Rebuild the review.",
    );
  }
  // Expiry limits first apply, not a read of an already committed immutable receipt.
  const selected = validateApplyByDigestRequest({ ...snapshot, state: "active", expiresAt: undefined }, request);
  const identities = [...new Set(selected.map((decision) => decision.identityKey))].sort((a, b) => a.localeCompare(b));
  if (stableStringify(identities) !== stableStringify(receipt.selectedIdentityKeys)) {
    throw new ReviewContractError(
      "persisted_preview_digest_mismatch",
      "Receipt identities do not match the persisted preview.",
    );
  }
  return { batch, receipt };
}

export async function applyByDigest(
  input: ApplyByDigestRequest,
  expectedSessionRevision?: number,
): Promise<ApplyByDigestResult> {
  assertSchema(SCHEMA_IDS.applyRequest, input);
  const request = structuredClone(input);
  const db = await database();
  // One coherent read also prevents a concurrent first apply from changing the
  // catalog halfway through preparation for an exact second submission.
  const read = db.transaction(WORKSPACE_STORES, "readonly");
  let observed;
  try {
    const [snapshot, receipt, meta, catalog, session] = await Promise.all([
      read.objectStore("previews").get(request.previewDigest),
      read.objectStore("receipts").get(request.previewDigest),
      read.objectStore("meta").get("workspace"),
      read.objectStore("catalog").getAll(),
      read.objectStore("reviewSessions").get(request.previewDigest),
    ]);
    const trustedSnapshot = requirePreview(snapshot);
    if (receipt) assertSchema(SCHEMA_IDS.receipt, receipt);
    const batch = receipt ? await read.objectStore("batches").get(receipt.batchId) : undefined;
    await read.done;
    observed = { snapshot: trustedSnapshot, receipt, meta, catalog, batch, session };
  } catch (error) {
    await abortAfterFailure(read);
    throw error;
  }
  await verifyPersistedPreview(observed.snapshot, request.previewDigest);
  const preview = observed.snapshot.preview;
  const currentProfile = getProfile(preview.profileId);
  if (
    preview.pack.target.app !== currentProfile.app ||
    preview.pack.target.profile !== currentProfile.id ||
    preview.pack.target.profileVersion !== currentProfile.version ||
    preview.profileVersion !== currentProfile.version
  ) {
    throw new Error("Preview target no longer matches the current application profile. Regenerate the preview.");
  }

  if (observed.receipt) {
    const result = replayResult(observed.snapshot, observed.receipt, observed.batch, request);
    validateApplySession(observed.snapshot, observed.session, request, expectedSessionRevision, true);
    return result;
  }
  const applicable = validateApplyByDigestRequest(observed.snapshot, request);
  validateApplySession(observed.snapshot, observed.session, request, expectedSessionRevision);
  const observedMeta = observed.meta;
  if (!observedMeta) throw new Error("Workspace metadata is missing.");
  if (observedMeta.revision !== preview.workspaceRevision) {
    throw new Error(
      "Preview is stale. Expected workspace revision " +
        preview.workspaceRevision +
        ", current revision is " +
        observedMeta.revision +
        ".",
    );
  }
  const byIdentity = new Map(observed.catalog.map((record) => [record.identityKey, record]));
  const byId = new Map(observed.catalog.map((record) => [record.id, record]));

  const now = timestampAtOrAfter(preview.createdAt, observedMeta.updatedAt, observed.session?.updatedAt);
  const batchId = randomId("batch");
  const prepared: PreparedApplyOperation[] = [];

  // Prepare canonical records and hashes before opening the write transaction.
  // The transaction then rechecks every observed identity and record before writing.
  for (const decision of applicable) {
    if (decision.status === "new") {
      const currentIdentityMatch = byIdentity.get(decision.identityKey);
      if (currentIdentityMatch) {
        throw new Error(`Identity ${decision.identityKey} now exists; regenerate the preview before applying records.`);
      }
      const record = await makeCatalogRecord(preview.profileId, decision.normalizedData, decision.evidence, {
        batchId,
        verification: catalogVerificationAfterCandidateImport({
          sourceClaim: preview.pack.source.verification,
        }),
        timestamp: now,
      });
      if (record.fingerprint !== decision.fingerprint || record.identityKey !== decision.identityKey) {
        throw new Error(
          `Candidate ${decision.candidateId} no longer canonicalizes to the reviewed identity and fingerprint.`,
        );
      }
      prepared.push({ kind: "add", record });
      continue;
    }

    if (!decision.existingRecordId)
      throw new Error(`Enrichment candidate ${decision.candidateId} is missing its existing record id.`);
    const before = byId.get(decision.existingRecordId);
    if (!before) throw new Error(`Existing record ${decision.existingRecordId} no longer exists.`);
    if (before.identityKey !== decision.identityKey)
      throw new Error(`Identity changed for record ${before.id}; regenerate the preview.`);
    if (!decision.existingFingerprint || before.fingerprint !== decision.existingFingerprint) {
      throw new Error(
        `Record ${before.displayName} changed after preview; regenerate the preview before enriching it.`,
      );
    }
    const after = await prepareMissingFieldEnrichment(
      before,
      decision.normalizedData,
      decision.evidence,
      currentProfile,
      {
        batchId,
        timestamp: now,
        sourceClaim: preview.pack.source.verification,
      },
    );
    prepared.push({ kind: "update", before, after });
  }

  const operations: ImportBatch["operations"] = prepared.map((operation) =>
    operation.kind === "add"
      ? { kind: "add", recordId: operation.record.id }
      : { kind: "update", recordId: operation.before.id, before: operation.before, after: operation.after },
  );

  const tx = db.transaction(WORKSPACE_STORES, "readwrite");
  try {
    const metaStore = tx.objectStore("meta");
    const catalogStore = tx.objectStore("catalog");
    const currentMeta = await metaStore.get("workspace");
    const previewStore = tx.objectStore("previews");
    const currentSnapshot = requirePreview(await previewStore.get(request.previewDigest));
    const existingReceipt = await tx.objectStore("receipts").get(request.previewDigest);
    const currentSession = await tx.objectStore("reviewSessions").get(request.previewDigest);
    if (existingReceipt) assertSchema(SCHEMA_IDS.receipt, existingReceipt);
    // Crypto completed before opening this transaction. Exact equality to that
    // verified immutable material rechecks the digest without an async crypto gap.
    if (immutableReviewMaterial(currentSnapshot) !== immutableReviewMaterial(observed.snapshot)) {
      throw new ReviewContractError(
        "persisted_preview_digest_mismatch",
        "Persisted preview changed after preflight. Regenerate the preview.",
      );
    }
    if (existingReceipt) {
      const result = replayResult(
        currentSnapshot,
        existingReceipt,
        await tx.objectStore("batches").get(existingReceipt.batchId),
        request,
      );
      validateApplySession(currentSnapshot, currentSession, request, expectedSessionRevision, true);
      await tx.done;
      return result;
    }
    validateApplyByDigestRequest(currentSnapshot, request);
    validateApplySession(currentSnapshot, currentSession, request, expectedSessionRevision);
    if (stableStringify(currentSession) !== stableStringify(observed.session))
      throw new ReviewSessionError(
        "review_session_revision_mismatch",
        "Saved selection changed during local apply. Resume the newest review.",
      );
    if (!currentMeta) throw new Error("Workspace metadata is missing.");
    if (currentMeta.revision !== preview.workspaceRevision) {
      throw new Error(
        `Preview is stale. Expected workspace revision ${preview.workspaceRevision}, current revision is ${currentMeta.revision}.`,
      );
    }

    for (const operation of prepared) {
      if (operation.kind === "add") {
        const currentIdentityMatch = await catalogStore.index("by-identity").get(operation.record.identityKey);
        if (currentIdentityMatch) {
          throw new Error(
            `Identity ${operation.record.identityKey} now exists; regenerate the preview before applying records.`,
          );
        }
        await catalogStore.add(operation.record);
        continue;
      }

      const current = await catalogStore.get(operation.before.id);
      if (!current) throw new Error(`Existing record ${operation.before.id} no longer exists.`);
      if (stableStringify(current) !== stableStringify(operation.before)) {
        throw new Error(`Record ${operation.before.displayName} changed after preflight; regenerate the preview.`);
      }
      await catalogStore.put(operation.after);
    }

    const nextWorkspaceRevision = nextRevision(currentMeta.revision);
    const batch: ImportBatch = {
      id: batchId,
      previewDigest: preview.digest,
      profileId: preview.profileId,
      profileVersion: preview.profileVersion,
      source: preview.pack.source,
      createdAt: preview.createdAt,
      appliedAt: now,
      workspaceRevisionBefore: currentMeta.revision,
      workspaceRevisionAfter: nextWorkspaceRevision,
      operations,
      addedCount: prepared.filter((operation) => operation.kind === "add").length,
      enrichedCount: prepared.filter((operation) => operation.kind === "update").length,
      skippedCount: preview.decisions.length - applicable.length,
    };
    const receipt = buildApplyReceipt(currentSnapshot, request, batch, randomId("receipt"));
    assertSchema(SCHEMA_IDS.receipt, receipt);
    await tx.objectStore("batches").add(batch);
    await metaStore.put({ ...currentMeta, revision: nextWorkspaceRevision, updatedAt: now });
    await previewStore.put({ ...currentSnapshot, state: "applied", appliedReceiptId: receipt.id });
    await tx.objectStore("receipts").add(receipt);
    if (currentSession) {
      const appliedSession: ReviewSession = {
        ...currentSession,
        state: "applied",
        appliedReceiptId: receipt.id,
        sessionRevision: currentSession.sessionRevision + 1,
        updatedAt: now,
      };
      assertReviewSession({ ...currentSnapshot, state: "applied", appliedReceiptId: receipt.id }, appliedSession);
      await tx.objectStore("reviewSessions").put(appliedSession);
    }
    await tx.done;
    return { batch, receipt };
  } catch (error) {
    await abortAfterFailure(tx);
    throw error;
  }
}

function validateApplySession(
  snapshot: PersistedPreviewSnapshot,
  session: ReviewSession | undefined,
  request: ApplyByDigestRequest,
  expected: number | undefined,
  replay = false,
): void {
  if (!session) {
    if (expected !== undefined) requireSession(session);
    return; // Historical v2 / protocol-only callers retain apply-by-digest support.
  }
  assertReviewSession(snapshot, session);
  if (expected !== undefined && !(replay && expected === session.sessionRevision - 1))
    assertSessionRevision(session, expected);
  const selected = selectReviewedCandidates(snapshot, request.selectedCandidateIds, true).map(
    (decision) => decision.candidateId,
  );
  if (stableStringify(selected) !== stableStringify(session.selectedCandidateIds))
    throw new ReviewSessionError(
      "review_session_revision_mismatch",
      "Apply selection differs from the saved review. Resume the newest selection.",
    );
}

export async function undoBatch(batchId: string): Promise<ImportBatch> {
  const db = await database();
  const tx = db.transaction(["catalog", "batches", "meta"], "readwrite");
  try {
    const batchStore = tx.objectStore("batches");
    const catalogStore = tx.objectStore("catalog");
    const metaStore = tx.objectStore("meta");
    const batch = await batchStore.get(batchId);
    const meta = await metaStore.get("workspace");
    if (!batch || !meta) throw new Error("Batch or workspace metadata could not be found.");
    if (batch.undoneAt) throw new Error("This batch has already been undone.");

    for (const operation of [...batch.operations].reverse()) {
      const current = await catalogStore.get(operation.recordId);
      if (operation.kind === "add") {
        if (!current) continue;
        if (current.batchId !== batch.id || current.updatedAt !== batch.appliedAt) {
          throw new Error(`Record ${current.displayName} changed after this batch; undo would discard later work.`);
        }
        await catalogStore.delete(operation.recordId);
      } else {
        if (!current) throw new Error(`Updated record ${operation.recordId} is missing; safe undo is not possible.`);
        if (stableStringify(current) !== stableStringify(operation.after)) {
          throw new Error(`Record ${current.displayName} changed after this batch; undo would discard later work.`);
        }
        await catalogStore.put(operation.before);
      }
    }

    const undoneAt = timestampAtOrAfter(batch.appliedAt, meta.updatedAt);
    const nextWorkspaceRevision = nextRevision(meta.revision);
    const undone: ImportBatch = {
      ...batch,
      undoneAt,
      workspaceRevisionAfterUndo: nextWorkspaceRevision,
    };
    await batchStore.put(undone);
    await metaStore.put({ ...meta, revision: nextWorkspaceRevision, updatedAt: undoneAt });
    await tx.done;
    return undone;
  } catch (error) {
    await abortAfterFailure(tx);
    throw error;
  }
}

export async function exportWorkspace(): Promise<WorkspaceBackupV2> {
  const db = await database();
  // A single readonly transaction prevents mixing catalog and review revisions.
  const tx = db.transaction(WORKSPACE_STORES, "readonly");
  const meta = await tx.objectStore("meta").get("workspace");
  if (!meta) throw new Error("Workspace metadata is missing.");
  const [catalog, batches, previews, receipts, reviewSessions] = await Promise.all([
    tx.objectStore("catalog").getAll(),
    tx.objectStore("batches").getAll(),
    tx.objectStore("previews").getAll(),
    tx.objectStore("receipts").getAll(),
    tx.objectStore("reviewSessions").getAll(),
  ]);
  await tx.done;
  const result = await buildWorkspaceBackupV2(timestampAtOrAfter(meta.updatedAt), {
    meta,
    catalog: catalog.sort((a, b) => a.id.localeCompare(b.id)),
    batches: batches.sort((a, b) => a.id.localeCompare(b.id)),
    previews: previews.sort((a, b) => a.digest.localeCompare(b.digest)),
    receipts: receipts.sort((a, b) => a.previewDigest.localeCompare(b.previewDigest)),
    reviewSessions: reviewSessions.sort((a, b) => a.previewDigest.localeCompare(b.previewDigest)),
  });
  assertTextByteLimit(JSON.stringify(result), MAX_WORKSPACE_BACKUP_BYTES, "Workspace backup");
  await validateWorkspaceBackup(result);
  return result;
}

export interface RestoreInspection {
  currentRevision: number;
  resultingRevision: number;
  currentRecords: number;
  currentBatches: number;
  incomingRecords: number;
  incomingBatches: number;
  incomingReviews: number;
  incomingReceipts: number;
  incomingSessions: number;
  overlappingIdentities: number;
  conflictingIdentities: number;
  profileVersions: string[];
  legacyV1: boolean;
  /** Exact same-origin review-state CAS value, not an authorization credential. */
  reviewGuard: string;
}

/** A non-mutating inspection. The returned revision acts as a restore compare-and-swap token. */
export async function inspectWorkspaceRestore(input: unknown): Promise<RestoreInspection> {
  const backup = await validateWorkspaceBackup(input);
  const db = await database();
  const tx = db.transaction(WORKSPACE_STORES, "readonly");
  const [meta, catalog, batches, previews, receipts, reviewSessions] = await Promise.all([
    tx.objectStore("meta").get("workspace"),
    tx.objectStore("catalog").getAll(),
    tx.objectStore("batches").getAll(),
    tx.objectStore("previews").getAll(),
    tx.objectStore("receipts").getAll(),
    tx.objectStore("reviewSessions").getAll(),
  ]);
  await tx.done;
  if (!meta) throw new Error("Workspace metadata is missing.");
  const byIdentity = new Map(catalog.map((record) => [record.identityKey, record]));
  let overlappingIdentities = 0;
  let conflictingIdentities = 0;
  for (const record of backup.catalog) {
    const existing = byIdentity.get(record.identityKey);
    if (existing) {
      overlappingIdentities += 1;
      if (existing.fingerprint !== record.fingerprint) conflictingIdentities += 1;
    }
  }
  const profiles = new Set([
    ...backup.catalog.map((record) => record.profileId + "@" + record.profileVersion),
    ...backup.batches.map((batch) => batch.profileId + "@" + batch.profileVersion),
    ...(backup.schemaVersion === "2.0"
      ? backup.reviewSessions.map((session) => session.profileId + "@" + session.profileVersion)
      : []),
  ]);
  return {
    currentRevision: meta.revision,
    resultingRevision: nextRevision(meta.revision, backup.meta.revision),
    currentRecords: catalog.length,
    currentBatches: batches.length,
    incomingRecords: backup.catalog.length,
    incomingBatches: backup.batches.length,
    incomingReviews: backup.schemaVersion === "2.0" ? backup.previews.length : 0,
    incomingReceipts: backup.schemaVersion === "2.0" ? backup.receipts.length : 0,
    incomingSessions: backup.schemaVersion === "2.0" ? backup.reviewSessions.length : 0,
    overlappingIdentities,
    conflictingIdentities,
    profileVersions: [...profiles].sort(),
    legacyV1: backup.schemaVersion === "1.0",
    reviewGuard: reviewStateGuard(previews, receipts, reviewSessions),
  };
}

export async function restoreWorkspace(
  backup: unknown,
  expectedCurrentRevision?: number,
  expectedReviewGuard?: string,
): Promise<void> {
  const validated = await validateWorkspaceBackup(backup);
  const db = await database();
  const tx = db.transaction(WORKSPACE_STORES, "readwrite");
  try {
    const catalogStore = tx.objectStore("catalog");
    const batchStore = tx.objectStore("batches");
    const metaStore = tx.objectStore("meta");
    const currentMeta = await metaStore.get("workspace");
    if (expectedCurrentRevision !== undefined && currentMeta?.revision !== expectedCurrentRevision) {
      throw new Error("Workspace changed after restore inspection. Inspect the backup again before replacing it.");
    }
    if (expectedReviewGuard !== undefined) {
      const [previews, receipts, sessions] = await Promise.all([
        tx.objectStore("previews").getAll(),
        tx.objectStore("receipts").getAll(),
        tx.objectStore("reviewSessions").getAll(),
      ]);
      if (reviewStateGuard(previews, receipts, sessions) !== expectedReviewGuard) {
        throw new Error(
          "Saved reviews changed after restore inspection. Inspect the backup again before replacing it.",
        );
      }
    }
    await catalogStore.clear();
    await batchStore.clear();
    const previewStore = tx.objectStore("previews");
    const receiptStore = tx.objectStore("receipts");
    const sessionStore = tx.objectStore("reviewSessions");
    await previewStore.clear();
    await receiptStore.clear();
    await sessionStore.clear();
    for (const record of validated.catalog) await catalogStore.put(record);
    for (const batch of validated.batches) await batchStore.put(batch);
    if (validated.schemaVersion === "2.0") {
      for (const preview of validated.previews) await previewStore.put(preview);
      for (const receipt of validated.receipts) await receiptStore.put(receipt);
      for (const session of validated.reviewSessions) await sessionStore.put(session);
    }
    const updatedAt = timestampAtOrAfter(validated.meta.updatedAt, currentMeta?.updatedAt);
    await metaStore.put({
      ...validated.meta,
      revision: nextRevision(validated.meta.revision, currentMeta?.revision),
      updatedAt,
      seeded: true,
    });
    await tx.done;
  } catch (error) {
    await abortAfterFailure(tx);
    throw error;
  }
}

export async function resetWorkspace(seedDemo = true): Promise<void> {
  const db = await database();
  const now = new Date().toISOString();
  const demoRecords = seedDemo ? await prepareDemoRecords(now) : [];
  const tx = db.transaction(WORKSPACE_STORES, "readwrite");
  try {
    const catalogStore = tx.objectStore("catalog");
    const batchStore = tx.objectStore("batches");
    const metaStore = tx.objectStore("meta");
    const currentMeta = await metaStore.get("workspace");
    await catalogStore.clear();
    await batchStore.clear();
    await tx.objectStore("previews").clear();
    await tx.objectStore("receipts").clear();
    await tx.objectStore("reviewSessions").clear();
    for (const record of demoRecords) await catalogStore.put(record);
    const timestamp = timestampAtOrAfter(currentMeta?.updatedAt, now);
    await metaStore.put({
      key: "workspace",
      revision: nextRevision(currentMeta?.revision),
      createdAt: timestamp,
      updatedAt: timestamp,
      seeded: true,
    });
    await tx.done;
  } catch (error) {
    await abortAfterFailure(tx);
    throw error;
  }
}

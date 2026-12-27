import { isPlainObject, sha256Hex, stableStringify } from "./canonical";
import { assertPreviewDigest } from "./preview";
import { assertReviewSession, type ReviewSession } from "./review-session";
import { type ApplyReceipt, type PersistedPreviewSnapshot } from "./review-contract";
import { assertSchema, SCHEMA_IDS } from "./schema-validation";
import type { CatalogRecord, ImportBatch, WorkspaceExport, WorkspaceMeta } from "./types";

export const BACKUP_V2_MEMBERS = ["meta", "catalog", "batches", "previews", "receipts", "reviewSessions"] as const;
type MemberName = (typeof BACKUP_V2_MEMBERS)[number];
type MemberHash = { count: number; bytes: number; sha256: string };
export interface WorkspaceBackupV2 {
  kind: "nw.infusion-workspace-backup";
  schemaVersion: "2.0";
  exportedAt: string;
  meta: WorkspaceMeta;
  catalog: CatalogRecord[];
  batches: ImportBatch[];
  previews: PersistedPreviewSnapshot[];
  receipts: ApplyReceipt[];
  reviewSessions: ReviewSession[];
  manifest: {
    application: "data-ingestion-studio";
    applicationVersion: string;
    sourceRevision: number;
    profiles: Array<{ id: string; version: string }>;
    members: Record<MemberName, MemberHash>;
    undefinedPaths: string[];
    workspaceDigest: string;
  };
}
export type WorkspaceBackup = WorkspaceExport | WorkspaceBackupV2;
type BackupMaterial = Pick<WorkspaceBackupV2, MemberName>;

function materialOf(value: BackupMaterial): BackupMaterial {
  return {
    meta: value.meta,
    catalog: value.catalog,
    batches: value.batches,
    previews: value.previews,
    receipts: value.receipts,
    reviewSessions: value.reviewSessions,
  };
}

function profileVersions(value: BackupMaterial): Array<{ id: string; version: string }> {
  const versions = new Map<string, { id: string; version: string }>();
  for (const entry of [
    ...value.catalog,
    ...value.batches,
    ...value.previews.map((p) => p.preview),
    ...value.reviewSessions,
  ]) {
    const id = "profileId" in entry ? entry.profileId : undefined;
    const version = "profileVersion" in entry ? entry.profileVersion : undefined;
    if (id && version) versions.set(JSON.stringify([id, version]), { id, version });
  }
  return [...versions.values()].sort((a, b) => a.id.localeCompare(b.id) || a.version.localeCompare(b.version));
}

/** Explicit own undefined values are meaningful to persisted preview digests. JSON omits them. */
function collectUndefinedPaths(material: BackupMaterial): string[] {
  const paths: string[] = [];
  let nodes = 0;
  const visit = (value: unknown, pointer: string, depth: number): void => {
    if (++nodes > 1_000_000 || depth > 64) throw new Error("Backup exceeds traversal safety limits.");
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      const path = pointer + "/" + key.replace(/~/g, "~0").replace(/\//g, "~1");
      if (child === undefined) {
        paths.push(path);
        if (paths.length > 100_000 || path.length > 1024)
          throw new Error("Backup exceeds undefined-field manifest limits.");
      } else {
        visit(child, path, depth + 1);
      }
    }
  };
  for (const key of BACKUP_V2_MEMBERS) visit(material[key], "/" + key, 0);
  return paths.sort();
}

function rehydrateUndefinedPaths(material: BackupMaterial, paths: string[]): void {
  if (paths.some((path, index) => index > 0 && paths[index - 1] >= path))
    throw new Error("Invalid backup v2: undefined paths must be sorted and unique.");
  let prior: string | undefined;
  for (const path of paths) {
    if (path === prior) throw new Error("Invalid backup v2: repeated undefined path.");
    prior = path;
    const parts = path
      .slice(1)
      .split("/")
      .map((item) => {
        if (/~(?![01])/.test(item)) throw new Error("Invalid backup v2: malformed path escape.");
        return item.replace(/~1/g, "/").replace(/~0/g, "~");
      });
    const root = parts.shift() as MemberName;
    if (!BACKUP_V2_MEMBERS.includes(root) || !parts.length)
      throw new Error("Invalid backup v2: undefined path is outside workspace members.");
    let parent: unknown = material[root];
    while (parts.length > 1) {
      const key = parts.shift()!;
      if (!parent || typeof parent !== "object" || !Object.prototype.hasOwnProperty.call(parent, key))
        throw new Error("Invalid backup v2: undefined path parent is missing.");
      parent = (parent as Record<string, unknown>)[key];
    }
    const key = parts[0];
    if (!parent || typeof parent !== "object" || ["__proto__", "constructor", "prototype"].includes(key))
      throw new Error("Invalid backup v2: unsafe undefined path.");
    if (Array.isArray(parent)) {
      if (!/^(?:0|[1-9]\d*)$/.test(key) || Number(key) >= parent.length || parent[Number(key)] !== null)
        throw new Error("Invalid backup v2: undefined array path.");
      parent[Number(key)] = undefined;
    } else {
      if (Object.prototype.hasOwnProperty.call(parent, key))
        throw new Error("Invalid backup v2: undefined path would overwrite data.");
      Object.defineProperty(parent, key, { value: undefined, enumerable: true, writable: true, configurable: true });
    }
  }
}

async function memberHash(value: unknown): Promise<{ bytes: number; sha256: string }> {
  const canonical = stableStringify(value);
  return { bytes: new TextEncoder().encode(canonical).byteLength, sha256: await sha256Hex(canonical) };
}

async function expectedManifest(
  value: BackupMaterial,
  undefinedPaths: string[],
  exportedAt: string,
  applicationVersion: string,
) {
  const members = {} as Record<MemberName, MemberHash>;
  for (const key of BACKUP_V2_MEMBERS) {
    const content = value[key];
    members[key] = {
      count: Array.isArray(content) ? content.length : 1,
      ...(await memberHash(content)),
    };
  }
  return {
    application: "data-ingestion-studio" as const,
    applicationVersion,
    sourceRevision: value.meta.revision,
    profiles: profileVersions(value),
    members,
    undefinedPaths,
    workspaceDigest: await sha256Hex(
      stableStringify({
        application: "data-ingestion-studio",
        applicationVersion,
        exportedAt,
        material: materialOf(value),
        undefinedPaths,
      }),
    ),
  };
}

/** Build a portable backup from a single committed IndexedDB read snapshot. */
export async function buildWorkspaceBackupV2(
  exportedAt: string,
  material: BackupMaterial,
  applicationVersion = "0.1.0",
): Promise<WorkspaceBackupV2> {
  // The caller is responsible for acquiring material within one readonly transaction.
  // Serialize once so manifests describe the exact JSON bytes exported to a file.
  const undefinedPaths = collectUndefinedPaths(material);
  const snapshot = JSON.parse(JSON.stringify(materialOf(material))) as BackupMaterial;
  const manifest = await expectedManifest(snapshot, undefinedPaths, exportedAt, applicationVersion);
  const backup: WorkspaceBackupV2 = {
    kind: "nw.infusion-workspace-backup",
    schemaVersion: "2.0",
    exportedAt,
    ...snapshot,
    manifest,
  };
  assertSchema(SCHEMA_IDS.backupV2, backup);
  return backup;
}

/**
 * Validate members, content digests, references and immutable review lineage.
 * Hashes detect damage, not authenticity: a hostile author can forge new hashes.
 */
export async function validateWorkspaceBackupV2(
  input: unknown,
  validateLegacy: (value: unknown) => Promise<WorkspaceExport>,
): Promise<WorkspaceBackupV2> {
  assertSchema(SCHEMA_IDS.backupV2, input);
  if (!isPlainObject(input)) throw new Error("Invalid backup v2 object.");
  const raw = structuredClone(input) as unknown as WorkspaceBackupV2;
  const legacy = await validateLegacy({
    kind: raw.kind,
    schemaVersion: "1.0",
    exportedAt: raw.exportedAt,
    meta: raw.meta,
    catalog: raw.catalog,
    batches: raw.batches,
  });
  const material: BackupMaterial = JSON.parse(
    JSON.stringify({
      meta: legacy.meta,
      catalog: legacy.catalog,
      batches: legacy.batches,
      previews: raw.previews,
      receipts: raw.receipts,
      reviewSessions: raw.reviewSessions,
    }),
  ) as BackupMaterial;
  const expected = await expectedManifest(
    material,
    raw.manifest.undefinedPaths,
    raw.exportedAt,
    raw.manifest.applicationVersion,
  );
  if (
    raw.manifest.application !== expected.application ||
    raw.manifest.applicationVersion !== expected.applicationVersion ||
    raw.manifest.sourceRevision !== expected.sourceRevision ||
    stableStringify(raw.manifest.profiles) !== stableStringify(expected.profiles) ||
    stableStringify(raw.manifest.members) !== stableStringify(expected.members) ||
    stableStringify(raw.manifest.undefinedPaths) !== stableStringify(expected.undefinedPaths) ||
    raw.manifest.workspaceDigest !== expected.workspaceDigest
  ) {
    throw new Error("Invalid backup v2 manifest: member counts, sizes, hashes, versions or workspace digest differ.");
  }

  rehydrateUndefinedPaths(material, raw.manifest.undefinedPaths);
  // Re-run schema checks after restoring explicit undefined keys; the manifest cannot smuggle new fields.
  assertSchema(SCHEMA_IDS.backupV2, { ...raw, ...material });

  const previews = new Map<string, PersistedPreviewSnapshot>();
  for (const snapshot of material.previews) {
    if (previews.has(snapshot.digest)) throw new Error("Invalid backup v2: duplicate preview digest.");
    await assertPreviewDigest(snapshot.preview);
    if (snapshot.digest !== snapshot.preview.digest)
      throw new Error("Invalid backup v2: stored preview digest mismatch.");
    previews.set(snapshot.digest, snapshot);
  }
  const batchById = new Map(material.batches.map((batch) => [batch.id, batch]));
  const receipts = new Map<string, ApplyReceipt>();
  const receiptIds = new Set<string>();
  for (const receipt of material.receipts) {
    const snapshot = previews.get(receipt.previewDigest);
    const batch = batchById.get(receipt.batchId);
    if (
      receipts.has(receipt.previewDigest) ||
      receiptIds.has(receipt.id) ||
      !snapshot ||
      snapshot.state !== "applied" ||
      snapshot.appliedReceiptId !== receipt.id ||
      snapshot.preview.id !== receipt.previewId ||
      snapshot.preview.profileId !== receipt.profileId ||
      snapshot.preview.profileVersion !== receipt.profileVersion ||
      !batch ||
      batch.previewDigest !== receipt.previewDigest ||
      batch.workspaceRevisionBefore !== receipt.workspaceRevisionBefore ||
      batch.workspaceRevisionAfter !== receipt.workspaceRevisionAfter ||
      batch.appliedAt !== receipt.appliedAt ||
      snapshot.preview.workspaceRevision !== receipt.workspaceRevisionBefore
    )
      throw new Error("Invalid backup v2: receipt/batch/preview lineage mismatch.");
    receipts.set(receipt.previewDigest, receipt);
    receiptIds.add(receipt.id);
  }
  for (const snapshot of previews.values()) {
    if (snapshot.state === "applied" && !receipts.has(snapshot.digest))
      throw new Error("Invalid backup v2: applied preview is missing its receipt.");
    if (snapshot.state !== "applied" && receipts.has(snapshot.digest))
      throw new Error("Invalid backup v2: inactive preview has an unexpected receipt.");
  }
  const sessionDigests = new Set<string>();
  for (const session of material.reviewSessions) {
    if (sessionDigests.has(session.previewDigest)) throw new Error("Invalid backup v2: duplicate review session.");
    sessionDigests.add(session.previewDigest);
    const snapshot = previews.get(session.previewDigest);
    if (!snapshot) throw new Error("Invalid backup v2: session has no persisted preview.");
    assertReviewSession(snapshot, session);
  }
  return {
    kind: "nw.infusion-workspace-backup",
    schemaVersion: "2.0",
    exportedAt: raw.exportedAt,
    ...material,
    manifest: raw.manifest,
  };
}

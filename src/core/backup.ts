import {
  buildIdentityKey,
  canonicalizeRecord,
  displayNameFor,
  isPlainObject,
  sha256Hex,
  stableStringify,
} from "./canonical";
import { getProfile } from "./profiles";
import { validateWorkspaceBackupV2, type WorkspaceBackup } from "./backup-v2";
import { assertSchema, SCHEMA_IDS } from "./schema-validation";
import { scanForSensitiveData } from "./security";
import { validateRecord } from "./validation";
import type {
  BatchOperation,
  CatalogRecord,
  ImportBatch,
  PackSource,
  SourceEvidence,
  VerificationLevel,
  WorkspaceExport,
  WorkspaceMeta,
} from "./types";

const MAX_BACKUP_RECORDS = 50_000;
const MAX_BACKUP_BATCHES = 25_000;
const MAX_BATCH_OPERATIONS = 50_000;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const VERIFICATION_LEVELS = new Set<VerificationLevel>(["unverified", "reviewed", "source-backed", "official"]);
const SOURCE_KINDS = new Set<PackSource["kind"]>([
  "llm",
  "official-dataset",
  "curated",
  "manual",
  "migration",
  "unknown",
]);

function fail(path: string, message: string): never {
  throw new Error(`Invalid workspace backup at ${path}: ${message}`);
}

function asObject(value: unknown, path: string): Record<string, unknown> {
  if (!isPlainObject(value)) fail(path, "expected an object.");
  return value;
}

function assertAllowedKeys(value: Record<string, unknown>, allowed: readonly string[], path: string): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (!allowedSet.has(key)) fail(`${path}.${key}`, "unexpected field.");
  }
}

function asArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) fail(path, "expected an array.");
  return value;
}

function asString(value: unknown, path: string, options: { allowEmpty?: boolean } = {}): string {
  if (typeof value !== "string") fail(path, "expected a string.");
  if (!options.allowEmpty && value.trim().length === 0) fail(path, "must not be empty.");
  return value;
}

function asNonNegativeInteger(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0)
    fail(path, "expected a non-negative integer.");
  return value;
}

function asBoolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") fail(path, "expected a boolean.");
  return value;
}

function asTimestamp(value: unknown, path: string): string {
  const timestamp = asString(value, path);
  if (!Number.isFinite(Date.parse(timestamp))) fail(path, "expected an ISO-compatible date-time string.");
  return timestamp;
}

function optionalString(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined;
  return asString(value, path);
}

function optionalTimestamp(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined;
  return asTimestamp(value, path);
}

function validateEvidence(value: unknown, path: string): SourceEvidence[] {
  return asArray(value, path).map((item, index) => {
    const evidencePath = `${path}[${index}]`;
    const evidence = asObject(item, evidencePath);
    assertAllowedKeys(
      evidence,
      [
        "id",
        "title",
        "provider",
        "url",
        "sourceRecordId",
        "publishedAt",
        "retrievedAt",
        "effectiveFrom",
        "effectiveTo",
        "note",
      ],
      evidencePath,
    );
    for (const key of ["id", "title", "provider", "url", "sourceRecordId", "note"] as const) {
      if (evidence[key] !== undefined) asString(evidence[key], `${evidencePath}.${key}`);
    }
    for (const key of ["publishedAt", "retrievedAt", "effectiveFrom", "effectiveTo"] as const) {
      if (evidence[key] !== undefined) asTimestamp(evidence[key], `${evidencePath}.${key}`);
    }
    return structuredClone(evidence) as SourceEvidence;
  });
}

function validatePackSource(value: unknown, path: string): PackSource {
  const source = asObject(value, path);
  assertAllowedKeys(
    source,
    ["kind", "generator", "generatedAt", "verification", "promptDigest", "sourceName", "sourceUrl", "sourceVintage"],
    path,
  );
  const kind = asString(source.kind, `${path}.kind`) as PackSource["kind"];
  if (!SOURCE_KINDS.has(kind)) fail(`${path}.kind`, `unsupported source kind “${kind}”.`);
  for (const key of ["generator", "promptDigest", "sourceName", "sourceUrl", "sourceVintage"] as const) {
    if (source[key] !== undefined) asString(source[key], `${path}.${key}`);
  }
  if (source.generatedAt !== undefined) asTimestamp(source.generatedAt, `${path}.generatedAt`);
  if (source.verification !== undefined && !VERIFICATION_LEVELS.has(source.verification as VerificationLevel)) {
    fail(`${path}.verification`, "unsupported verification level.");
  }
  const securityErrors = scanForSensitiveData(source, "source").filter((issue) => issue.severity === "error");
  if (securityErrors.length > 0) {
    fail(path, securityErrors.map((issue) => `${issue.code}: ${issue.message}`).join(" "));
  }
  return structuredClone(source) as unknown as PackSource;
}

async function validateCatalogRecord(value: unknown, path: string): Promise<CatalogRecord> {
  const record = asObject(value, path);
  assertAllowedKeys(
    record,
    [
      "id",
      "profileId",
      "profileVersion",
      "recordType",
      "identityKey",
      "displayName",
      "data",
      "evidence",
      "fingerprint",
      "verification",
      "createdAt",
      "updatedAt",
      "batchId",
      "sample",
    ],
    path,
  );
  const id = asString(record.id, `${path}.id`);
  const profileId = asString(record.profileId, `${path}.profileId`);
  const profileVersion = asString(record.profileVersion, `${path}.profileVersion`);
  const recordType = asString(record.recordType, `${path}.recordType`);
  const identityKey = asString(record.identityKey, `${path}.identityKey`);
  const displayName = asString(record.displayName, `${path}.displayName`);
  const data = asObject(record.data, `${path}.data`);
  const evidence = validateEvidence(record.evidence, `${path}.evidence`);
  const fingerprint = asString(record.fingerprint, `${path}.fingerprint`);
  if (!SHA256_PATTERN.test(fingerprint)) fail(`${path}.fingerprint`, "expected a lowercase SHA-256 hex digest.");
  const verification = asString(record.verification, `${path}.verification`) as VerificationLevel;
  if (!VERIFICATION_LEVELS.has(verification)) fail(`${path}.verification`, "unsupported verification level.");
  const createdAt = asTimestamp(record.createdAt, `${path}.createdAt`);
  const updatedAt = asTimestamp(record.updatedAt, `${path}.updatedAt`);
  if (Date.parse(updatedAt) < Date.parse(createdAt)) fail(`${path}.updatedAt`, "must not precede createdAt.");
  const batchId = optionalString(record.batchId, `${path}.batchId`);
  const sample = record.sample === undefined ? undefined : asBoolean(record.sample, `${path}.sample`);

  let profile;
  try {
    profile = getProfile(profileId);
  } catch {
    fail(`${path}.profileId`, `unknown profile “${profileId}”.`);
  }
  if (profile.version !== profileVersion) {
    fail(
      `${path}.profileVersion`,
      `profile ${profileId} expects version ${profile.version}, received ${profileVersion}.`,
    );
  }
  if (profile.recordType !== recordType) {
    fail(
      `${path}.recordType`,
      `profile ${profileId} expects record type ${profile.recordType}, received ${recordType}.`,
    );
  }

  const canonical = canonicalizeRecord(data, profile);
  const validationErrors = validateRecord(canonical, evidence, profile).filter((issue) => issue.severity === "error");
  if (validationErrors.length > 0) {
    fail(`${path}.data`, validationErrors.map((issue) => `${issue.code}: ${issue.message}`).join(" "));
  }
  const expectedIdentity = buildIdentityKey(canonical, profile);
  if (identityKey !== expectedIdentity) fail(`${path}.identityKey`, "does not match the canonical profile identity.");
  const expectedDisplayName = displayNameFor(canonical, profile);
  if (displayName !== expectedDisplayName) fail(`${path}.displayName`, "does not match the canonical display name.");
  const expectedFingerprint = await sha256Hex(stableStringify(canonical));
  if (fingerprint !== expectedFingerprint) fail(`${path}.fingerprint`, "does not match the canonical record content.");

  return {
    id,
    profileId,
    profileVersion,
    recordType,
    identityKey,
    displayName,
    data: structuredClone(canonical),
    evidence,
    fingerprint,
    verification,
    createdAt,
    updatedAt,
    batchId,
    sample,
  };
}

async function validateBatchOperation(value: unknown, path: string): Promise<BatchOperation> {
  const operation = asObject(value, path);
  const kind = asString(operation.kind, `${path}.kind`);
  if (kind === "add") {
    assertAllowedKeys(operation, ["kind", "recordId"], path);
    return { kind, recordId: asString(operation.recordId, `${path}.recordId`) };
  }
  if (kind !== "update") fail(`${path}.kind`, `unsupported batch operation “${kind}”.`);
  assertAllowedKeys(operation, ["kind", "recordId", "before", "after"], path);
  const recordId = asString(operation.recordId, `${path}.recordId`);
  const before = await validateCatalogRecord(operation.before, `${path}.before`);
  const after = await validateCatalogRecord(operation.after, `${path}.after`);
  if (before.id !== recordId || after.id !== recordId) fail(path, "update snapshots must match recordId.");
  if (before.identityKey !== after.identityKey) fail(path, "generic enrichment must not change canonical identity.");
  return { kind, recordId, before, after };
}

async function validateImportBatch(value: unknown, path: string): Promise<ImportBatch> {
  const batch = asObject(value, path);
  assertAllowedKeys(
    batch,
    [
      "id",
      "previewDigest",
      "profileId",
      "profileVersion",
      "source",
      "createdAt",
      "appliedAt",
      "workspaceRevisionBefore",
      "workspaceRevisionAfter",
      "operations",
      "addedCount",
      "enrichedCount",
      "skippedCount",
      "undoneAt",
      "workspaceRevisionAfterUndo",
    ],
    path,
  );
  const id = asString(batch.id, `${path}.id`);
  const previewDigest = asString(batch.previewDigest, `${path}.previewDigest`);
  if (!SHA256_PATTERN.test(previewDigest)) fail(`${path}.previewDigest`, "expected a lowercase SHA-256 hex digest.");
  const profileId = asString(batch.profileId, `${path}.profileId`);
  const profileVersion = asString(batch.profileVersion, `${path}.profileVersion`);
  let profile;
  try {
    profile = getProfile(profileId);
  } catch {
    fail(`${path}.profileId`, `unknown profile “${profileId}”.`);
  }
  if (profile.version !== profileVersion) fail(`${path}.profileVersion`, `expected ${profile.version}.`);
  const source = validatePackSource(batch.source, `${path}.source`);
  const createdAt = asTimestamp(batch.createdAt, `${path}.createdAt`);
  const appliedAt = asTimestamp(batch.appliedAt, `${path}.appliedAt`);
  if (Date.parse(appliedAt) < Date.parse(createdAt)) fail(`${path}.appliedAt`, "must not precede preview creation.");
  const workspaceRevisionBefore = asNonNegativeInteger(
    batch.workspaceRevisionBefore,
    `${path}.workspaceRevisionBefore`,
  );
  const workspaceRevisionAfter = asNonNegativeInteger(batch.workspaceRevisionAfter, `${path}.workspaceRevisionAfter`);
  if (workspaceRevisionAfter !== workspaceRevisionBefore + 1)
    fail(path, "an apply batch must advance the workspace revision exactly once.");
  const rawOperations = asArray(batch.operations, `${path}.operations`);
  if (rawOperations.length === 0) fail(`${path}.operations`, "an applied batch must contain at least one operation.");
  if (rawOperations.length > MAX_BATCH_OPERATIONS)
    fail(`${path}.operations`, `exceeds ${MAX_BATCH_OPERATIONS.toLocaleString()} operations.`);
  const operations: BatchOperation[] = [];
  const operationRecordIds = new Set<string>();
  for (let index = 0; index < rawOperations.length; index += 1) {
    const operation = await validateBatchOperation(rawOperations[index], `${path}.operations[${index}]`);
    if (operationRecordIds.has(operation.recordId)) {
      fail(
        `${path}.operations[${index}].recordId`,
        `record “${operation.recordId}” is mutated more than once in one batch.`,
      );
    }
    operationRecordIds.add(operation.recordId);
    if (operation.kind === "update") {
      if (operation.before.profileId !== profileId || operation.after.profileId !== profileId) {
        fail(`${path}.operations[${index}]`, "update snapshots do not match the batch profile.");
      }
      if (operation.after.batchId !== id)
        fail(`${path}.operations[${index}].after.batchId`, "must match the batch id.");
      if (operation.after.updatedAt !== appliedAt)
        fail(`${path}.operations[${index}].after.updatedAt`, "must match appliedAt.");
    }
    operations.push(operation);
  }
  const addedCount = asNonNegativeInteger(batch.addedCount, `${path}.addedCount`);
  const enrichedCount = asNonNegativeInteger(batch.enrichedCount, `${path}.enrichedCount`);
  const skippedCount = asNonNegativeInteger(batch.skippedCount, `${path}.skippedCount`);
  if (operations.filter((operation) => operation.kind === "add").length !== addedCount)
    fail(`${path}.addedCount`, "does not match add operations.");
  if (operations.filter((operation) => operation.kind === "update").length !== enrichedCount)
    fail(`${path}.enrichedCount`, "does not match update operations.");
  const undoneAt = optionalTimestamp(batch.undoneAt, `${path}.undoneAt`);
  const workspaceRevisionAfterUndo =
    batch.workspaceRevisionAfterUndo === undefined
      ? undefined
      : asNonNegativeInteger(batch.workspaceRevisionAfterUndo, `${path}.workspaceRevisionAfterUndo`);
  if (Boolean(undoneAt) !== Boolean(workspaceRevisionAfterUndo !== undefined)) {
    fail(path, "undoneAt and workspaceRevisionAfterUndo must either both exist or both be absent.");
  }
  if (undoneAt && Date.parse(undoneAt) < Date.parse(appliedAt)) fail(`${path}.undoneAt`, "must not precede appliedAt.");
  if (workspaceRevisionAfterUndo !== undefined && workspaceRevisionAfterUndo <= workspaceRevisionAfter) {
    fail(`${path}.workspaceRevisionAfterUndo`, "must be greater than the apply revision.");
  }

  return {
    id,
    previewDigest,
    profileId,
    profileVersion,
    source,
    createdAt,
    appliedAt,
    workspaceRevisionBefore,
    workspaceRevisionAfter,
    operations,
    addedCount,
    enrichedCount,
    skippedCount,
    undoneAt,
    workspaceRevisionAfterUndo,
  };
}

function validateMeta(value: unknown, path: string): WorkspaceMeta {
  const meta = asObject(value, path);
  assertAllowedKeys(meta, ["key", "revision", "createdAt", "updatedAt", "seeded"], path);
  if (meta.key !== "workspace") fail(`${path}.key`, "expected the literal workspace key.");
  const createdAt = asTimestamp(meta.createdAt, `${path}.createdAt`);
  const updatedAt = asTimestamp(meta.updatedAt, `${path}.updatedAt`);
  if (Date.parse(updatedAt) < Date.parse(createdAt)) fail(`${path}.updatedAt`, "must not precede createdAt.");
  return {
    key: "workspace",
    revision: asNonNegativeInteger(meta.revision, `${path}.revision`),
    createdAt,
    updatedAt,
    seeded: asBoolean(meta.seeded, `${path}.seeded`),
  };
}

export async function validateWorkspaceBackupV1(value: unknown): Promise<WorkspaceExport> {
  assertSchema(SCHEMA_IDS.backup, value);
  const backup = asObject(value, "$backup");
  assertAllowedKeys(backup, ["kind", "schemaVersion", "exportedAt", "meta", "catalog", "batches"], "$backup");
  if (backup.kind !== "nw.infusion-workspace-backup") fail("$backup.kind", "unsupported backup kind.");
  if (backup.schemaVersion !== "1.0") fail("$backup.schemaVersion", "unsupported backup schema version.");
  const exportedAt = asTimestamp(backup.exportedAt, "$backup.exportedAt");
  const meta = validateMeta(backup.meta, "$backup.meta");
  const rawCatalog = asArray(backup.catalog, "$backup.catalog");
  const rawBatches = asArray(backup.batches, "$backup.batches");
  if (rawCatalog.length > MAX_BACKUP_RECORDS)
    fail("$backup.catalog", `exceeds ${MAX_BACKUP_RECORDS.toLocaleString()} records.`);
  if (rawBatches.length > MAX_BACKUP_BATCHES)
    fail("$backup.batches", `exceeds ${MAX_BACKUP_BATCHES.toLocaleString()} batches.`);

  const catalog: CatalogRecord[] = [];
  const recordIds = new Set<string>();
  const identityKeys = new Set<string>();
  for (let index = 0; index < rawCatalog.length; index += 1) {
    const record = await validateCatalogRecord(rawCatalog[index], `$backup.catalog[${index}]`);
    if (recordIds.has(record.id)) fail(`$backup.catalog[${index}].id`, `duplicate record id “${record.id}”.`);
    if (identityKeys.has(record.identityKey))
      fail(`$backup.catalog[${index}].identityKey`, `duplicate canonical identity “${record.identityKey}”.`);
    recordIds.add(record.id);
    identityKeys.add(record.identityKey);
    catalog.push(record);
  }

  const batches: ImportBatch[] = [];
  const batchIds = new Set<string>();
  const eventRevisions = new Set<number>();
  let greatestRevision = 0;
  for (let index = 0; index < rawBatches.length; index += 1) {
    const batch = await validateImportBatch(rawBatches[index], `$backup.batches[${index}]`);
    if (batchIds.has(batch.id)) fail(`$backup.batches[${index}].id`, `duplicate batch id “${batch.id}”.`);
    batchIds.add(batch.id);
    for (const revision of [batch.workspaceRevisionAfter, batch.workspaceRevisionAfterUndo].filter(
      (item): item is number => item !== undefined,
    )) {
      if (eventRevisions.has(revision))
        fail(`$backup.batches[${index}]`, `workspace revision ${revision} is reused by multiple mutation events.`);
      eventRevisions.add(revision);
    }
    greatestRevision = Math.max(greatestRevision, batch.workspaceRevisionAfter, batch.workspaceRevisionAfterUndo ?? 0);
    if (!batch.undoneAt) {
      for (const operation of batch.operations) {
        if (!recordIds.has(operation.recordId)) {
          fail(
            `$backup.batches[${index}].operations`,
            `active batch references missing record “${operation.recordId}”.`,
          );
        }
      }
    }
    batches.push(batch);
  }
  if (meta.revision < greatestRevision) fail("$backup.meta.revision", "is older than recorded batch history.");

  return {
    kind: "nw.infusion-workspace-backup",
    schemaVersion: "1.0",
    exportedAt,
    meta,
    catalog,
    batches,
  };
}

/** Accept existing v1 files without upgrading them implicitly; v2 restores full review state. */
export async function validateWorkspaceBackup(value: unknown): Promise<WorkspaceBackup> {
  if (isPlainObject(value) && value.schemaVersion === "2.0") {
    return validateWorkspaceBackupV2(value, validateWorkspaceBackupV1);
  }
  return validateWorkspaceBackupV1(value);
}

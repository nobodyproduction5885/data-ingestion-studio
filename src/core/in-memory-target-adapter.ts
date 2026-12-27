import {
  buildIdentityKey,
  canonicalizeRecord,
  isEmptyValue,
  mergeMissingFields,
  sha256Hex,
  stableStringify,
  valuesEqual,
} from "./canonical";
import { freezeJson } from "./immutable";
import { getProfile } from "./profiles";
import { assertSchema, TARGET_SCHEMA_IDS, validateSchema } from "./schema-validation";
import { scanForSensitiveData } from "./security";
import { validateRecord } from "./validation";
import {
  ADAPTER_LIMITS,
  adapterFailure,
  canonicalTargetRequest,
  matchesTargetBinding,
  snapshotAdapterInput,
  supportsTargetProfile,
  targetRequestFingerprint,
  validateTargetApplyReceipt,
} from "./target-adapter";
import type {
  AdapterErrorCode,
  AdapterResult,
  CatalogManifestItem,
  CatalogManifestPage,
  CatalogManifestRequest,
  ReviewedTargetApplyRequest,
  TargetAdapter,
  TargetApplyReceipt,
  TargetCapabilities,
  TargetNativeIdentity,
  TargetOperation,
  TargetReceiptItem,
} from "./target-adapter";
import type { DataRecord, ProfileDocument, SourceEvidence, VerificationLevel } from "./types";

interface MemoryRecord extends CatalogManifestItem {
  data: DataRecord;
  evidence: SourceEvidence[];
}
export interface MemorySeed {
  targetRecordId: string;
  targetVersionToken: string;
  data: DataRecord;
  verification: VerificationLevel;
  evidence?: SourceEvidence[];
  targetIdentity?: TargetNativeIdentity;
}
export interface PromotionReview {
  studioIdentityKey: string;
  current: VerificationLevel;
  requestedLevel: Exclude<VerificationLevel, "unverified">;
  reviewedData: DataRecord;
  reviewedEvidence: SourceEvidence[];
}
export interface MemoryAdapterOptions {
  adapterId: string;
  adapterVersion: string;
  profileId: string;
  profileVersion: string;
  seeds?: MemorySeed[];
  maxManifestPageSize?: number;
  maxApplyItems?: number;
  maxRequestBytes?: number;
  supportedOperations?: TargetOperation[];
  verificationPromotionSupported?: boolean;
  /** Reviewed target-owned code, never supplied by imported JSON. Defaults to denial. */
  acceptPromotion?: (review: PromotionReview) => boolean;
  /** Deterministic fixture time by default; real targets own their clock. */
  clock?: () => string;
}
interface MemoryState {
  revision: number;
  nextId: number;
  nextVersion: number;
  records: MemoryRecord[];
  receipts: TargetApplyReceipt[];
}
class Rejection extends Error {
  constructor(readonly code: AdapterErrorCode) {
    super(code);
  }
}
function reject(code: AdapterErrorCode): never {
  throw new Rejection(code);
}
function publicItem(record: MemoryRecord): CatalogManifestItem {
  const { targetRecordId, studioIdentityKey, fingerprint, verification, targetVersionToken, targetIdentity } = record;
  return {
    targetRecordId,
    studioIdentityKey,
    fingerprint,
    verification,
    targetVersionToken,
    ...(targetIdentity ? { targetIdentity: structuredClone(targetIdentity) } : {}),
  };
}
const levelRank = { unverified: 0, reviewed: 1, "source-backed": 2, official: 3 };

/** Conformance fixture only: no persistence, discovery, target service or transport. */
export class InMemoryTargetAdapter implements TargetAdapter {
  private state: MemoryState = freezeJson({ revision: 0, nextId: 1, nextVersion: 1, records: [], receipts: [] });
  private tail: Promise<void> = Promise.resolve();
  private readonly profile: ProfileDocument;
  private readonly capabilities: TargetCapabilities;
  private readonly acceptPromotion: (review: PromotionReview) => boolean;
  private readonly clock: () => string;

  private constructor(options: MemoryAdapterOptions) {
    this.profile = getProfile(options.profileId, options.profileVersion);
    this.capabilities = freezeJson({
      contractVersion: "1.0",
      adapterId: options.adapterId,
      adapterVersion: options.adapterVersion,
      targetApp: this.profile.app,
      supportedProfiles: [{ profileId: this.profile.id, profileVersion: this.profile.version }],
      supportedOperations: [...(options.supportedOperations ?? ["add", "enrich_missing_fields"])],
      maxManifestPageSize: options.maxManifestPageSize ?? ADAPTER_LIMITS.pageItems,
      maxApplyItems: options.maxApplyItems ?? ADAPTER_LIMITS.applyItems,
      maxRequestBytes: options.maxRequestBytes ?? ADAPTER_LIMITS.requestBytes,
      undoSupported: false,
      verificationPromotionSupported: options.verificationPromotionSupported ?? false,
    });
    assertSchema(TARGET_SCHEMA_IDS.capabilities, this.capabilities);
    this.acceptPromotion = options.acceptPromotion ?? (() => false);
    this.clock = options.clock ?? (() => "2026-09-27T00:00:00.000Z");
  }
  static async create(options: MemoryAdapterOptions): Promise<InMemoryTargetAdapter> {
    const adapter = new InMemoryTargetAdapter(options);
    const seeds = snapshotAdapterInput(options.seeds ?? []) as MemorySeed[];
    const records: MemoryRecord[] = [];
    for (const seed of seeds) {
      const data = canonicalizeRecord(seed.data, adapter.profile);
      const evidence = seed.evidence ?? [];
      if (validateRecord(data, evidence, adapter.profile).some((issue) => issue.severity === "error"))
        reject("target_validation_failed");
      const record: MemoryRecord = {
        targetRecordId: seed.targetRecordId,
        targetVersionToken: seed.targetVersionToken,
        studioIdentityKey: buildIdentityKey(data, adapter.profile),
        fingerprint: await sha256Hex(stableStringify(data)),
        verification: seed.verification,
        data,
        evidence,
        ...(seed.targetIdentity ? { targetIdentity: seed.targetIdentity } : {}),
      };
      if (
        records.some(
          (other) =>
            other.targetRecordId === record.targetRecordId || other.studioIdentityKey === record.studioIdentityKey,
        )
      )
        reject("target_identity_exists");
      records.push(record);
    }
    const page = {
      ...adapter.binding(),
      targetRevision: adapter.revision(),
      items: records.map(publicItem),
      nextCursor: null,
    };
    // Seed fixtures are bounded too; this is not a target-database loading API.
    assertSchema(TARGET_SCHEMA_IDS.manifest, page);
    adapter.state = freezeJson({ ...adapter.state, records });
    return adapter;
  }
  private binding() {
    const { contractVersion, adapterId, adapterVersion, targetApp } = this.capabilities;
    return {
      contractVersion,
      adapterId,
      adapterVersion,
      targetApp,
      profileId: this.profile.id,
      profileVersion: this.profile.version,
    };
  }
  describe(): TargetCapabilities {
    return freezeJson(structuredClone(this.capabilities));
  }
  revision(): string {
    return `revision:${this.state.revision}`;
  }

  manifest(input: CatalogManifestRequest): AdapterResult<CatalogManifestPage> {
    let request: CatalogManifestRequest;
    try {
      request = snapshotAdapterInput(input) as CatalogManifestRequest;
    } catch {
      return adapterFailure("request_invalid");
    }
    if (validateSchema(TARGET_SCHEMA_IDS.manifestRequest, request).length) return adapterFailure("request_invalid");
    if (!matchesTargetBinding(request, this.capabilities)) return adapterFailure("adapter_mismatch");
    if (!supportsTargetProfile(request, this.capabilities)) return adapterFailure("profile_unsupported");
    if (request.limit > this.capabilities.maxManifestPageSize) return adapterFailure("limits_exceeded");
    const snapshot = this.state;
    const records = [...snapshot.records].sort((a, b) =>
      a.targetRecordId < b.targetRecordId ? -1 : a.targetRecordId > b.targetRecordId ? 1 : 0,
    );
    let offset = 0;
    if (request.cursor !== undefined) {
      const match = /^m1:(0|[1-9]\d*):([1-9]\d*):([1-9]\d*)$/.exec(request.cursor);
      if (
        !match ||
        Number(match[1]) !== snapshot.revision ||
        Number(match[3]) !== request.limit ||
        !Number.isSafeInteger(Number(match[2])) ||
        Number(match[2]) % request.limit !== 0 ||
        Number(match[2]) >= records.length
      )
        return adapterFailure("manifest_cursor_invalid");
      offset = Number(match[2]);
    }
    const next = offset + request.limit;
    const page: CatalogManifestPage = {
      ...this.binding(),
      targetRevision: `revision:${snapshot.revision}`,
      items: records.slice(offset, next).map(publicItem),
      nextCursor: next < records.length ? `m1:${snapshot.revision}:${next}:${request.limit}` : null,
    };
    return freezeJson({ ok: true, value: page });
  }

  apply(input: ReviewedTargetApplyRequest): Promise<AdapterResult<TargetApplyReceipt>> {
    let request: ReviewedTargetApplyRequest;
    try {
      request = snapshotAdapterInput(input, this.capabilities.maxRequestBytes) as ReviewedTargetApplyRequest;
    } catch (error) {
      return Promise.resolve(
        adapterFailure(
          error instanceof Error && error.message === "limits_exceeded" ? "limits_exceeded" : "request_invalid",
        ),
      );
    }
    if (validateSchema(TARGET_SCHEMA_IDS.request, request).length)
      return Promise.resolve(adapterFailure("request_invalid"));
    request = freezeJson(canonicalTargetRequest(request));
    // Capture caller data before the first await; serialize target mutations.
    const job = this.tail.then(() => this.commit(request));
    this.tail = job.then(
      () => undefined,
      () => undefined,
    );
    return job;
  }

  private async commit(request: ReviewedTargetApplyRequest): Promise<AdapterResult<TargetApplyReceipt>> {
    try {
      if (!matchesTargetBinding(request, this.capabilities)) reject("adapter_mismatch");
      if (!supportsTargetProfile(request, this.capabilities)) reject("profile_unsupported");
      if (request.items.length > this.capabilities.maxApplyItems) reject("limits_exceeded");
      if (request.items.some((item) => !this.capabilities.supportedOperations.includes(item.operation)))
        reject("operation_unsupported");
      if (
        new Set(request.items.map((item) => item.candidateId)).size !== request.items.length ||
        new Set(request.items.map((item) => item.studioIdentityKey)).size !== request.items.length
      )
        reject("request_invalid");
      const requestFingerprint = await targetRequestFingerprint(request);
      const replay = this.state.receipts.find(
        (receipt) => receipt.requestId === request.requestId || receipt.previewDigest === request.previewDigest,
      );
      if (replay) {
        if (replay.requestFingerprint !== requestFingerprint) reject("replay_mismatch");
        if (!(await validateTargetApplyReceipt(replay, request, this.capabilities))) reject("receipt_invalid");
        return freezeJson({ ok: true, value: structuredClone(replay) });
      }
      const before = this.state;
      if (request.expectedTargetRevision !== this.revision()) reject("target_revision_stale");
      if (scanForSensitiveData(request.source, "source").some((issue) => issue.severity === "error"))
        reject("target_validation_failed");
      const staged = structuredClone(before);
      const items: TargetReceiptItem[] = [];
      const promotions: PromotionReview[] = [];
      for (const item of request.items) {
        // Reject malformed raw fields before canonicalization can normalize or
        // discard them; the reviewed input itself must satisfy the contract.
        if (validateSchema(this.profile.recordSchemaId, item.reviewedData).length) reject("target_validation_failed");
        const data = canonicalizeRecord(item.reviewedData, this.profile);
        if (validateRecord(data, item.reviewedEvidence, this.profile).some((issue) => issue.severity === "error"))
          reject("target_validation_failed");
        if (buildIdentityKey(data, this.profile) !== item.studioIdentityKey) reject("candidate_identity_mismatch");
        if ((await sha256Hex(stableStringify(data))) !== item.candidateFingerprint)
          reject("candidate_fingerprint_mismatch");
        const existing = staged.records.find((record) => record.studioIdentityKey === item.studioIdentityKey);
        let record: MemoryRecord;
        if (item.operation === "add") {
          if (existing) reject("target_identity_exists");
          let targetRecordId: string;
          do {
            targetRecordId = `00000000-0000-4000-8000-${(staged.nextId++).toString(16).padStart(12, "0")}`;
          } while (staged.records.some((record) => record.targetRecordId === targetRecordId));
          record = {
            targetRecordId,
            studioIdentityKey: item.studioIdentityKey,
            fingerprint: item.candidateFingerprint,
            verification: "unverified",
            targetVersionToken: "",
            data,
            evidence: structuredClone(item.reviewedEvidence),
          };
        } else {
          const target = staged.records.find((record) => record.targetRecordId === item.targetRecordId);
          if (!target) reject("target_record_missing");
          if (target.studioIdentityKey !== item.studioIdentityKey || target !== existing)
            reject("candidate_identity_mismatch");
          if (target.targetVersionToken !== item.expectedTargetVersionToken) reject("target_version_stale");
          for (const [field, candidate] of Object.entries(data)) {
            if (
              !isEmptyValue(candidate) &&
              !isEmptyValue(target.data[field]) &&
              !valuesEqual(candidate, target.data[field])
            )
              reject("target_validation_failed");
          }
          const merged = canonicalizeRecord(mergeMissingFields(target.data, data), this.profile);
          if (
            buildIdentityKey(merged, this.profile) !== item.studioIdentityKey ||
            validateRecord(merged, item.reviewedEvidence, this.profile).some((issue) => issue.severity === "error")
          )
            reject("target_validation_failed");
          record = {
            ...target,
            data: merged,
            fingerprint: await sha256Hex(stableStringify(merged)),
            evidence: [
              ...new Map(
                [...target.evidence, ...item.reviewedEvidence].map((value) => [stableStringify(value), value]),
              ).values(),
            ],
          };
        }
        const action = item.verificationAction ?? { kind: "none" as const };
        if (action.kind === "request_promotion") {
          if (!this.capabilities.verificationPromotionSupported) reject("verification_action_unsupported");
          if (levelRank[action.requestedLevel] <= levelRank[record.verification])
            reject("verification_policy_rejected");
          promotions.push({
            studioIdentityKey: item.studioIdentityKey,
            current: record.verification,
            requestedLevel: action.requestedLevel,
            reviewedData: data,
            reviewedEvidence: item.reviewedEvidence,
          });
          record.verification = action.requestedLevel;
        }
        do {
          record.targetVersionToken = `version:${staged.nextVersion++}`;
        } while (staged.records.some((other) => other.targetVersionToken === record.targetVersionToken));
        items.push({
          candidateId: item.candidateId,
          studioIdentityKey: item.studioIdentityKey,
          candidateFingerprint: item.candidateFingerprint,
          targetRecordId: record.targetRecordId,
          targetVersionTokenBefore: existing?.targetVersionToken ?? null,
          targetVersionToken: record.targetVersionToken,
          targetFingerprint: record.fingerprint,
          operation: item.operation,
          verificationBefore: existing?.verification ?? null,
          verificationAfter: record.verification,
          verificationAction: action,
        });
        if (existing) staged.records[staged.records.indexOf(existing)] = record;
        else staged.records.push(record);
      }
      staged.revision++;
      const receipt: TargetApplyReceipt = {
        ...this.binding(),
        receiptId: `receipt:${staged.revision}`,
        requestId: request.requestId,
        requestFingerprint,
        previewDigest: request.previewDigest,
        targetRevisionBefore: request.expectedTargetRevision,
        targetRevisionAfter: `revision:${staged.revision}`,
        appliedAt: this.clock(),
        items,
      };
      if (!(await validateTargetApplyReceipt(receipt, request, this.capabilities))) reject("receipt_invalid");
      // All async preparation is complete. Policy is independently target-owned,
      // then the original state is rechecked immediately before the single swap.
      for (const review of promotions)
        if (this.acceptPromotion(freezeJson(structuredClone(review))) !== true) reject("verification_policy_rejected");
      if (this.state !== before) reject("target_revision_stale");
      staged.receipts.push(receipt);
      const result: AdapterResult<TargetApplyReceipt> = freezeJson({ ok: true, value: structuredClone(receipt) });
      this.state = freezeJson(staged);
      return result;
    } catch (error) {
      return adapterFailure(error instanceof Rejection ? error.code : "apply_atomicity_failed");
    }
  }

  receipt(receiptId: string): AdapterResult<TargetApplyReceipt> {
    if (typeof receiptId !== "string" || receiptId.length > 128 || !receiptId.length)
      return adapterFailure("request_invalid");
    const receipt = this.state.receipts.find((value) => value.receiptId === receiptId);
    if (!receipt) return adapterFailure("receipt_not_found");
    return freezeJson({ ok: true, value: structuredClone(receipt) });
  }

  /** Fixture-only owner edit, outside the protocol, to exercise stale target tokens/revisions. */
  advanceTargetVersion(targetRecordId: string): void {
    const next = structuredClone(this.state);
    const target = next.records.find((record) => record.targetRecordId === targetRecordId);
    if (!target) throw new Error("target_record_missing");
    do {
      target.targetVersionToken = `version:${next.nextVersion++}`;
    } while (this.state.records.some((record) => record.targetVersionToken === target.targetVersionToken));
    next.revision++;
    this.state = freezeJson(next);
  }
  /** Test observation only; never returned by the manifest or exported as a target service. */
  inspectState(): string {
    return stableStringify(this.state);
  }
}

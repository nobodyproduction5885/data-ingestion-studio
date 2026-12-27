import { sha256Hex, stableStringify } from "./canonical";
import { freezeJson } from "./immutable";
import { TARGET_SCHEMA_IDS, validateSchema } from "./schema-validation";
import type { DataRecord, PackSource, SourceEvidence, VerificationLevel } from "./types";

export const TARGET_CONTRACT_VERSION = "1.0" as const;
export const ADAPTER_LIMITS = Object.freeze({
  pageItems: 100,
  applyItems: 100,
  requestBytes: 1_000_000,
  depth: 32,
  nodes: 100_000,
});
export type TargetOperation = "add" | "enrich_missing_fields";
export type VerificationAction =
  | { kind: "none" }
  | { kind: "request_promotion"; requestedLevel: Exclude<VerificationLevel, "unverified">; reason: string };
export interface TargetBinding {
  contractVersion: typeof TARGET_CONTRACT_VERSION;
  adapterId: string;
  adapterVersion: string;
  targetApp: string;
}
export interface TargetProfileBinding {
  profileId: string;
  profileVersion: string;
}
export interface TargetCapabilities extends TargetBinding {
  supportedProfiles: TargetProfileBinding[];
  supportedOperations: TargetOperation[];
  maxManifestPageSize: number;
  maxApplyItems: number;
  maxRequestBytes: number;
  undoSupported: false;
  verificationPromotionSupported: boolean;
}
/** Optional bounded native identity descriptor, never arbitrary target history. */
export interface TargetNativeIdentity {
  scheme: string;
  value: string;
}
export interface CatalogManifestItem {
  targetRecordId: string;
  studioIdentityKey: string;
  fingerprint: string;
  verification: VerificationLevel;
  targetVersionToken: string;
  targetIdentity?: TargetNativeIdentity;
}
export interface CatalogManifestRequest extends TargetBinding, TargetProfileBinding {
  limit: number;
  cursor?: string;
}
export interface CatalogManifestPage extends TargetBinding, TargetProfileBinding {
  targetRevision: string;
  items: CatalogManifestItem[];
  nextCursor: string | null;
}
interface ReviewedItem {
  candidateId: string;
  studioIdentityKey: string;
  candidateFingerprint: string;
  reviewedData: DataRecord;
  reviewedEvidence: SourceEvidence[];
  verificationAction?: VerificationAction;
}
export type ReviewedTargetItem = ReviewedItem &
  (
    | { operation: "add"; targetRecordId?: never; expectedTargetVersionToken?: never }
    | { operation: "enrich_missing_fields"; targetRecordId: string; expectedTargetVersionToken: string }
  );
export interface ReviewedTargetApplyRequest extends TargetBinding, TargetProfileBinding {
  requestId: string;
  previewDigest: string;
  expectedTargetRevision: string;
  source: PackSource;
  items: ReviewedTargetItem[];
}
export interface TargetReceiptItem {
  candidateId: string;
  studioIdentityKey: string;
  candidateFingerprint: string;
  targetRecordId: string;
  targetVersionTokenBefore: string | null;
  targetVersionToken: string;
  targetFingerprint: string;
  operation: TargetOperation;
  verificationBefore: VerificationLevel | null;
  verificationAfter: VerificationLevel;
  verificationAction: VerificationAction;
}
export interface TargetApplyReceipt extends TargetBinding, TargetProfileBinding {
  receiptId: string;
  requestId: string;
  requestFingerprint: string;
  previewDigest: string;
  targetRevisionBefore: string;
  targetRevisionAfter: string;
  appliedAt: string;
  items: TargetReceiptItem[];
}
export const ADAPTER_ERROR_CODES = [
  "request_invalid",
  "limits_exceeded",
  "adapter_mismatch",
  "profile_unsupported",
  "operation_unsupported",
  "manifest_cursor_invalid",
  "target_revision_stale",
  "target_record_missing",
  "target_version_stale",
  "target_identity_exists",
  "candidate_identity_mismatch",
  "candidate_fingerprint_mismatch",
  "target_validation_failed",
  "verification_action_unsupported",
  "verification_policy_rejected",
  "replay_mismatch",
  "apply_atomicity_failed",
  "receipt_invalid",
  "receipt_not_found",
] as const;
export type AdapterErrorCode = (typeof ADAPTER_ERROR_CODES)[number];
export interface AdapterFailure {
  contractVersion: "1.0";
  code: AdapterErrorCode;
  message: string;
}
export type AdapterResult<T> = { ok: true; value: T } | { ok: false; error: AdapterFailure };
export interface TargetAdapter {
  describe(): TargetCapabilities;
  revision(): string;
  manifest(request: CatalogManifestRequest): AdapterResult<CatalogManifestPage>;
  apply(request: ReviewedTargetApplyRequest): Promise<AdapterResult<TargetApplyReceipt>>;
  receipt(receiptId: string): AdapterResult<TargetApplyReceipt>;
}

export function adapterFailure(code: AdapterErrorCode): { ok: false; error: AdapterFailure } {
  // Fixed application text, with no input values, exception messages or target internals.
  return freezeJson({
    ok: false,
    error: {
      contractVersion: "1.0",
      code,
      message: "The target adapter rejected the operation. No changes were made.",
    },
  });
}

/** JSON protocol boundary, before cloning, hashing or walking untrusted records. */
export function snapshotAdapterInput(input: unknown, maxBytes: number = ADAPTER_LIMITS.requestBytes): unknown {
  let nodes = 0;
  let bytes = 0;
  const visit = (value: unknown, depth: number): void => {
    if (++nodes > ADAPTER_LIMITS.nodes || depth > ADAPTER_LIMITS.depth) throw new Error("limits_exceeded");
    if (typeof value === "string") bytes += new TextEncoder().encode(value).length;
    else if (typeof value === "number") {
      if (!Number.isFinite(value)) throw new Error("request_invalid");
    } else if (value !== null && typeof value === "object") {
      if (Object.prototype.toString.call(value) !== "[object Object]" && !Array.isArray(value))
        throw new Error("request_invalid");
      for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
        if (Array.isArray(value) && key === "length") continue;
        if (descriptor.get || descriptor.set || !descriptor.enumerable) throw new Error("request_invalid");
        bytes += new TextEncoder().encode(key).length;
        visit(descriptor.value, depth + 1);
      }
      if (Object.getOwnPropertySymbols(value).length) throw new Error("request_invalid");
    } else if (value !== null && typeof value !== "boolean") throw new Error("request_invalid");
    if (bytes > maxBytes) throw new Error("limits_exceeded");
  };
  visit(input, 0);
  const serialized = JSON.stringify(input);
  if (new TextEncoder().encode(serialized).length > maxBytes) throw new Error("limits_exceeded");
  return JSON.parse(serialized);
}

/** Only item order and omitted none actions are normalized; all other intent is bound. */
export function canonicalTargetRequest(request: ReviewedTargetApplyRequest): ReviewedTargetApplyRequest {
  return {
    ...request,
    items: request.items
      .map((item) => ({ ...item, verificationAction: item.verificationAction ?? { kind: "none" as const } }))
      .sort((a, b) => (a.candidateId < b.candidateId ? -1 : a.candidateId > b.candidateId ? 1 : 0)),
  };
}
export async function targetRequestFingerprint(request: ReviewedTargetApplyRequest): Promise<string> {
  return sha256Hex(stableStringify(canonicalTargetRequest(request)));
}
export function matchesTargetBinding(value: TargetBinding, capabilities: TargetCapabilities): boolean {
  return (
    value.contractVersion === capabilities.contractVersion &&
    value.adapterId === capabilities.adapterId &&
    value.adapterVersion === capabilities.adapterVersion &&
    value.targetApp === capabilities.targetApp
  );
}
export function supportsTargetProfile(value: TargetProfileBinding, capabilities: TargetCapabilities): boolean {
  return capabilities.supportedProfiles.some(
    (p) => p.profileId === value.profileId && p.profileVersion === value.profileVersion,
  );
}

/** Structural AND request/capability binding. Target-owned policy acceptance is additionally required at commit. */
export async function validateTargetApplyReceipt(
  value: unknown,
  input: ReviewedTargetApplyRequest,
  capabilitiesInput: TargetCapabilities,
): Promise<boolean> {
  let receipt: TargetApplyReceipt;
  let request: ReviewedTargetApplyRequest;
  let capabilities: TargetCapabilities;
  try {
    receipt = snapshotAdapterInput(value) as TargetApplyReceipt;
    request = snapshotAdapterInput(input) as ReviewedTargetApplyRequest;
    capabilities = snapshotAdapterInput(capabilitiesInput) as TargetCapabilities;
  } catch {
    return false;
  }
  if (
    validateSchema(TARGET_SCHEMA_IDS.receipt, receipt).length ||
    validateSchema(TARGET_SCHEMA_IDS.request, request).length ||
    validateSchema(TARGET_SCHEMA_IDS.capabilities, capabilities).length
  )
    return false;
  if (
    !matchesTargetBinding(receipt, capabilities) ||
    !matchesTargetBinding(request, capabilities) ||
    !supportsTargetProfile(receipt, capabilities) ||
    receipt.profileId !== request.profileId ||
    receipt.profileVersion !== request.profileVersion ||
    receipt.requestId !== request.requestId ||
    receipt.previewDigest !== request.previewDigest ||
    receipt.targetRevisionBefore !== request.expectedTargetRevision ||
    receipt.targetRevisionAfter === receipt.targetRevisionBefore ||
    receipt.items.length !== request.items.length ||
    receipt.items.length > capabilities.maxApplyItems ||
    receipt.requestFingerprint !== (await targetRequestFingerprint(request))
  )
    return false;
  const candidates = new Map(request.items.map((item) => [item.candidateId, item]));
  const ids = new Set<string>(),
    identities = new Set<string>(),
    targets = new Set<string>();
  if (candidates.size !== request.items.length) return false;
  for (const item of receipt.items) {
    const selected = candidates.get(item.candidateId);
    if (
      !selected ||
      ids.has(item.candidateId) ||
      identities.has(item.studioIdentityKey) ||
      targets.has(item.targetRecordId) ||
      item.studioIdentityKey !== selected.studioIdentityKey ||
      item.candidateFingerprint !== selected.candidateFingerprint ||
      item.operation !== selected.operation ||
      !capabilities.supportedOperations.includes(item.operation) ||
      stableStringify(item.verificationAction) !== stableStringify(selected.verificationAction ?? { kind: "none" })
    )
      return false;
    if (
      selected.operation === "enrich_missing_fields" &&
      (item.targetRecordId !== selected.targetRecordId ||
        item.targetVersionTokenBefore !== selected.expectedTargetVersionToken ||
        item.targetVersionToken === item.targetVersionTokenBefore)
    )
      return false;
    if (selected.operation === "add" && item.targetFingerprint !== selected.candidateFingerprint) return false;
    if (item.verificationAction.kind === "none") {
      if (item.verificationAfter !== (item.verificationBefore ?? "unverified")) return false;
    } else if (
      !capabilities.verificationPromotionSupported ||
      item.verificationAfter !== item.verificationAction.requestedLevel ||
      ["unverified", "reviewed", "source-backed", "official"].indexOf(item.verificationAfter) <=
        ["unverified", "reviewed", "source-backed", "official"].indexOf(item.verificationBefore ?? "unverified")
    )
      return false;
    ids.add(item.candidateId);
    identities.add(item.studioIdentityKey);
    targets.add(item.targetRecordId);
  }
  return true;
}

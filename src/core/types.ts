export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type DataRecord = Record<string, unknown>;

export type TrustTier = "creative" | "reference" | "authoritative";
export type VerificationLevel = "unverified" | "reviewed" | "source-backed" | "official";
export type InfusionOperation = "add" | "enrich_missing_fields" | "relate" | "alias" | "classify";
export type ResolvedInfusionOperation = InfusionOperation | "auto";

export interface SourceEvidence {
  id?: string;
  title?: string;
  provider?: string;
  url?: string;
  sourceRecordId?: string;
  publishedAt?: string;
  retrievedAt?: string;
  effectiveFrom?: string;
  effectiveTo?: string;
  note?: string;
}

export interface PackSource {
  kind: "llm" | "official-dataset" | "curated" | "manual" | "migration" | "unknown";
  generator?: string;
  generatedAt?: string;
  verification?: VerificationLevel;
  promptDigest?: string;
  sourceName?: string;
  sourceUrl?: string;
  sourceVintage?: string;
}

export interface InfusionPackRecord {
  recordType?: string;
  operation?: InfusionOperation;
  identity?: DataRecord;
  data: DataRecord;
  evidence?: SourceEvidence[];
  note?: string;
}

export interface InfusionPack {
  kind: "nw.infusion-pack";
  schemaVersion: "1.0";
  target: {
    app: string;
    profile: string;
    profileVersion: string;
  };
  source: PackSource;
  records: InfusionPackRecord[];
}

export type IssueSeverity = "error" | "warning" | "info";

export interface ValidationIssue {
  code: string;
  severity: IssueSeverity;
  message: string;
  path?: string;
}

export interface InfusionProfile {
  /** Present on every registered document; optional for synthetic core-helper callers. */
  recordSchemaId?: string;
  adapter?: {
    targetApp: string;
    identityMapping: "adapter-owned";
    targetIdAssignment: "target-owned";
    contractVersion: "1.0";
  };
  id: string;
  version: string;
  name: string;
  app: string;
  recordType: string;
  description: string;
  trustTier: TrustTier;
  identityFields: string[];
  aliasFields: string[];
  displayField: string;
  requiredFields: string[];
  allowedFields: string[];
  forbiddenFields: string[];
  protectedFields: string[];
  volatileFields: string[];
  evidenceRequiredFields: string[];
  unorderedArrayFields: string[];
  minUsefulnessScore: number;
  promptInstructions: string[];
  exampleRecord: DataRecord;
  fieldDescriptions: Record<string, string>;
}

export interface ProfileDocument extends InfusionProfile {
  recordSchemaId: string;
}

export interface CatalogRecord {
  id: string;
  profileId: string;
  profileVersion: string;
  recordType: string;
  identityKey: string;
  displayName: string;
  data: DataRecord;
  evidence: SourceEvidence[];
  fingerprint: string;
  verification: VerificationLevel;
  createdAt: string;
  updatedAt: string;
  batchId?: string;
  sample?: boolean;
}

export type DecisionStatus =
  | "new"
  | "enrich_existing"
  | "exact_duplicate"
  | "probable_duplicate"
  | "conflict"
  | "invalid"
  | "low_value"
  | "unsupported";

export interface FieldDiff {
  field: string;
  kind: "add" | "same" | "conflict" | "candidate_omits";
  existing?: unknown;
  candidate?: unknown;
}

export interface UsefulnessBreakdown {
  completeness: number;
  novelty: number;
  specificity: number;
  provenance: number;
  structure: number;
  total: number;
}

export interface CandidateDecision {
  candidateId: string;
  recordIndex: number;
  operation: ResolvedInfusionOperation;
  status: DecisionStatus;
  identityKey: string;
  displayName: string;
  normalizedData: DataRecord;
  evidence: SourceEvidence[];
  fingerprint: string;
  existingRecordId?: string;
  existingFingerprint?: string;
  probableDuplicateId?: string;
  similarity?: number;
  diffs: FieldDiff[];
  issues: ValidationIssue[];
  usefulness: UsefulnessBreakdown;
  selected: boolean;
}

export interface PreviewSummary {
  total: number;
  new: number;
  enrichExisting: number;
  exactDuplicates: number;
  probableDuplicates: number;
  conflicts: number;
  invalid: number;
  lowValue: number;
  unsupported: number;
  selected: number;
}

export interface PreviewResult {
  id: string;
  profileId: string;
  profileVersion: string;
  workspaceRevision: number;
  createdAt: string;
  pack: InfusionPack;
  decisions: CandidateDecision[];
  summary: PreviewSummary;
  digest: string;
}

export interface AddBatchOperation {
  kind: "add";
  recordId: string;
}

export interface UpdateBatchOperation {
  kind: "update";
  recordId: string;
  before: CatalogRecord;
  after: CatalogRecord;
}

export type BatchOperation = AddBatchOperation | UpdateBatchOperation;

export interface ImportBatch {
  id: string;
  previewDigest: string;
  profileId: string;
  profileVersion: string;
  source: PackSource;
  createdAt: string;
  appliedAt: string;
  workspaceRevisionBefore: number;
  workspaceRevisionAfter: number;
  operations: BatchOperation[];
  addedCount: number;
  enrichedCount: number;
  skippedCount: number;
  undoneAt?: string;
  workspaceRevisionAfterUndo?: number;
}

export interface WorkspaceMeta {
  key: "workspace";
  revision: number;
  createdAt: string;
  updatedAt: string;
  seeded: boolean;
}

export interface WorkspaceExport {
  kind: "nw.infusion-workspace-backup";
  schemaVersion: "1.0";
  exportedAt: string;
  meta: WorkspaceMeta;
  catalog: CatalogRecord[];
  batches: ImportBatch[];
}

export interface ParsedInput {
  format: "json" | "jsonl" | "yaml" | "csv" | "markdown" | "plain";
  pack: InfusionPack;
  warnings: string[];
}

import YAML from "yaml";
import { assertSchema, SCHEMA_IDS } from "./schema-validation";
import { parseCsvRows, validateColumnHeaders } from "./csv";
import { isPlainObject, normalizeWhitespace } from "./canonical";
import { assertTextByteLimit, MAX_INFUSION_INPUT_BYTES } from "./limits";
import type {
  DataRecord,
  InfusionPack,
  InfusionPackRecord,
  InfusionProfile,
  PackSource,
  ParsedInput,
  SourceEvidence,
  VerificationLevel,
} from "./types";

export type InputFormat = ParsedInput["format"] | "auto";

const MAX_RECORDS = 10_000;
const MAX_DEPTH = 32;
const MAX_NODES = 250_000;
const SOURCE_KINDS = new Set<PackSource["kind"]>([
  "llm",
  "official-dataset",
  "curated",
  "manual",
  "migration",
  "unknown",
]);
const VERIFICATION_LEVELS = new Set<VerificationLevel>(["unverified", "reviewed", "source-backed", "official"]);
const EVIDENCE_FIELDS = new Set([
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
]);

function assertBounded(value: unknown): void {
  let nodes = 0;
  const visit = (current: unknown, depth: number): void => {
    nodes += 1;
    if (nodes > MAX_NODES) throw new Error(`Input exceeds the ${MAX_NODES.toLocaleString()}-node safety limit.`);
    if (depth > MAX_DEPTH) throw new Error(`Input exceeds the maximum nesting depth of ${MAX_DEPTH}.`);
    if (Array.isArray(current)) current.forEach((item) => visit(item, depth + 1));
    else if (isPlainObject(current)) Object.values(current).forEach((item) => visit(item, depth + 1));
  };
  visit(value, 0);
}

function requiredString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.trim().length === 0) throw new Error(`${path} must be a non-empty string.`);
  return value;
}

function optionalString(value: unknown, path: string): string | undefined {
  return value === undefined ? undefined : requiredString(value, path);
}

function assertAllowedKeys(value: Record<string, unknown>, allowed: Set<string>, path: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(`${path}.${key} is not part of Infusion Pack v1.`);
  }
}

function coerceScalar(value: string): unknown {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null") return null;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed) && !/^-?0\d/.test(trimmed)) {
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && (!Number.isInteger(numeric) || Number.isSafeInteger(numeric))) return numeric;
  }
  if ((trimmed.startsWith("[") && trimmed.endsWith("]")) || (trimmed.startsWith("{") && trimmed.endsWith("}"))) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

function parseDelimited(input: string, delimiter: string): DataRecord[] {
  if (delimiter !== ",") throw new Error("Unsupported delimited input.");
  const rows = parseCsvRows(input);
  const headers = validateColumnHeaders(rows[0]);
  return rows.slice(1).map((values) => {
    const record: DataRecord = {};
    headers.forEach((header, index) => {
      record[header] = coerceScalar(values[index]);
    });
    return record;
  });
}

function parseMarkdownTable(input: string): DataRecord[] {
  const lines = input
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("|") && line.endsWith("|"));
  if (lines.length < 3) throw new Error("Markdown table input needs a header, separator, and data row.");
  const cells = (line: string) =>
    line
      .slice(1, -1)
      .split("|")
      .map((cell) => normalizeWhitespace(cell));
  const headers = validateColumnHeaders(cells(lines[0]));
  const separator = cells(lines[1]);
  if (separator.length !== headers.length) throw new Error("Markdown header/separator widths differ.");
  if (!separator.every((cell) => /^:?-{3,}:?$/.test(cell))) throw new Error("Markdown table separator row is invalid.");
  return lines.slice(2).map((line) => {
    const values = cells(line);
    if (values.length !== headers.length) throw new Error("Markdown record width differs from its header.");
    const record: DataRecord = {};
    headers.forEach((header, index) => {
      record[header] = coerceScalar(values[index] ?? "");
    });
    return record;
  });
}

function detectFormat(input: string): Exclude<InputFormat, "auto"> {
  const trimmed = input.trim();
  if (!trimmed) return "plain";
  if (/^\s*\|.+\|\s*$/m.test(trimmed) && /\|\s*:?-{3,}/.test(trimmed)) return "markdown";
  const lines = trimmed.split(/\r?\n/).filter(Boolean);
  if (lines.length > 1 && lines.every((line) => line.trim().startsWith("{") && line.trim().endsWith("}")))
    return "jsonl";
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return "json";
  if (lines.length > 1 && lines[0].includes(",")) return "csv";
  if (/^[\w-]+:\s+/m.test(trimmed)) return "yaml";
  return "plain";
}

function normalizeEvidence(value: unknown, path: string): SourceEvidence[] {
  if (!Array.isArray(value)) throw new Error(`${path} must be an array.`);
  return value.map((item, index) => {
    const itemPath = `${path}[${index}]`;
    if (!isPlainObject(item)) throw new Error(`${itemPath} must be an object.`);
    assertAllowedKeys(item, EVIDENCE_FIELDS, itemPath);
    const normalized: SourceEvidence = {};
    for (const key of EVIDENCE_FIELDS) {
      const fieldValue = optionalString(item[key], `${itemPath}.${key}`);
      if (fieldValue !== undefined) normalized[key as keyof SourceEvidence] = fieldValue;
    }
    return normalized;
  });
}

function normalizeCanonicalRecord(value: unknown, index: number): InfusionPackRecord {
  const path = `records[${index}]`;
  if (!isPlainObject(value)) throw new Error(`${path} must be an object.`);
  assertAllowedKeys(value, new Set(["recordType", "operation", "identity", "data", "evidence", "note"]), path);
  if (!isPlainObject(value.data)) throw new Error(`${path}.data must be an object.`);

  const normalized: InfusionPackRecord = { data: structuredClone(value.data) };
  const recordType = optionalString(value.recordType, `${path}.recordType`);
  if (recordType !== undefined) normalized.recordType = recordType;
  const operation = optionalString(value.operation, `${path}.operation`);
  if (operation !== undefined) normalized.operation = operation as InfusionPackRecord["operation"];
  if (value.identity !== undefined) {
    if (!isPlainObject(value.identity)) throw new Error(`${path}.identity must be an object.`);
    normalized.identity = structuredClone(value.identity);
  }
  if (value.evidence !== undefined) normalized.evidence = normalizeEvidence(value.evidence, `${path}.evidence`);
  const note = optionalString(value.note, `${path}.note`);
  if (note !== undefined) normalized.note = note;
  return normalized;
}

function normalizePackTarget(value: unknown): InfusionPack["target"] {
  if (!isPlainObject(value)) throw new Error("target must be an object.");
  assertAllowedKeys(value, new Set(["app", "profile", "profileVersion"]), "target");
  return {
    app: requiredString(value.app, "target.app"),
    profile: requiredString(value.profile, "target.profile"),
    profileVersion: requiredString(value.profileVersion, "target.profileVersion"),
  };
}

function normalizePackSource(value: unknown): PackSource {
  if (!isPlainObject(value)) throw new Error("source must be an object.");
  assertAllowedKeys(
    value,
    new Set([
      "kind",
      "generator",
      "generatedAt",
      "verification",
      "promptDigest",
      "sourceName",
      "sourceUrl",
      "sourceVintage",
    ]),
    "source",
  );
  const kind = requiredString(value.kind, "source.kind") as PackSource["kind"];
  if (!SOURCE_KINDS.has(kind)) throw new Error(`source.kind “${kind}” is not supported by Infusion Pack v1.`);
  const normalized: PackSource = { kind };
  for (const key of ["generator", "promptDigest", "sourceName", "sourceUrl", "sourceVintage"] as const) {
    const fieldValue = optionalString(value[key], `source.${key}`);
    if (fieldValue !== undefined) normalized[key] = fieldValue;
  }
  const generatedAt = optionalString(value.generatedAt, "source.generatedAt");
  if (generatedAt !== undefined) {
    if (!Number.isFinite(Date.parse(generatedAt)))
      throw new Error("source.generatedAt must be a valid date-time string.");
    normalized.generatedAt = generatedAt;
  }
  const verification = optionalString(value.verification, "source.verification") as VerificationLevel | undefined;
  if (verification !== undefined) {
    if (!VERIFICATION_LEVELS.has(verification)) {
      throw new Error(`source.verification “${verification}” is not supported by Infusion Pack v1.`);
    }
    normalized.verification = verification;
  }
  return normalized;
}

function normalizeCanonicalPack(value: Record<string, unknown>): InfusionPack {
  assertSchema(SCHEMA_IDS.pack, value);
  assertAllowedKeys(value, new Set(["kind", "schemaVersion", "target", "source", "records"]), "$pack");
  if (value.schemaVersion !== "1.0") {
    throw new Error(`Infusion Pack schema version “${String(value.schemaVersion)}” is not supported.`);
  }
  if (!Array.isArray(value.records) || value.records.length === 0) {
    throw new Error("records must contain at least one candidate record.");
  }
  if (value.records.length > MAX_RECORDS) {
    throw new Error(
      `Pack contains ${value.records.length.toLocaleString()} records; the maximum is ${MAX_RECORDS.toLocaleString()}.`,
    );
  }
  return {
    kind: "nw.infusion-pack",
    schemaVersion: "1.0",
    target: normalizePackTarget(value.target),
    source: normalizePackSource(value.source),
    records: value.records.map(normalizeCanonicalRecord),
  };
}

function normalizeRecords(value: unknown): InfusionPackRecord[] {
  let rawRecords: unknown[];
  if (Array.isArray(value)) {
    rawRecords = value;
  } else if (isPlainObject(value) && Array.isArray(value.records)) {
    rawRecords = value.records;
  } else {
    rawRecords = [value];
  }

  if (rawRecords.length > MAX_RECORDS)
    throw new Error(
      `Input contains ${rawRecords.length.toLocaleString()} records; the maximum is ${MAX_RECORDS.toLocaleString()}.`,
    );

  return rawRecords.map((item, index) => {
    if (!isPlainObject(item)) {
      return { data: { value: item }, note: `Wrapped scalar record from index ${index}.` };
    }
    if (isPlainObject(item.data)) {
      return {
        recordType: typeof item.recordType === "string" ? item.recordType : undefined,
        operation: typeof item.operation === "string" ? (item.operation as InfusionPackRecord["operation"]) : undefined,
        identity: isPlainObject(item.identity) ? item.identity : undefined,
        data: item.data,
        evidence: Array.isArray(item.evidence) ? (item.evidence as InfusionPackRecord["evidence"]) : [],
        note: typeof item.note === "string" ? item.note : undefined,
      };
    }
    return { data: item };
  });
}

function wrapPack(value: unknown, profile: InfusionProfile): InfusionPack {
  if (isPlainObject(value) && value.kind === "nw.infusion-pack") return normalizeCanonicalPack(value);

  const pack: InfusionPack = {
    kind: "nw.infusion-pack",
    schemaVersion: "1.0",
    target: { app: profile.app, profile: profile.id, profileVersion: profile.version },
    source: { kind: "unknown", generatedAt: new Date().toISOString(), verification: "unverified" },
    records: normalizeRecords(value),
  };
  assertSchema(SCHEMA_IDS.pack, pack);
  return pack;
}

export function parseInput(
  input: string,
  profile: InfusionProfile,
  requestedFormat: InputFormat = "auto",
): ParsedInput {
  assertTextByteLimit(input, MAX_INFUSION_INPUT_BYTES, "Input");
  const trimmed = input.trim();
  if (!trimmed) throw new Error("Paste or upload data before previewing an import.");
  const format = requestedFormat === "auto" ? detectFormat(trimmed) : requestedFormat;
  const warnings: string[] = [];
  let parsed: unknown;

  switch (format) {
    case "json":
      parsed = JSON.parse(trimmed);
      break;
    case "jsonl":
      parsed = trimmed
        .split(/\r?\n/)
        .filter((line) => line.trim())
        .map((line, index) => {
          try {
            return JSON.parse(line);
          } catch (error) {
            throw new Error(
              `JSONL line ${index + 1} is invalid: ${error instanceof Error ? error.message : String(error)}`,
              { cause: error },
            );
          }
        });
      break;
    case "yaml":
      parsed = YAML.parse(trimmed, { maxAliasCount: 50 });
      break;
    case "csv":
      parsed = parseDelimited(trimmed, ",");
      break;
    case "markdown":
      parsed = parseMarkdownTable(trimmed);
      break;
    case "plain": {
      const lines = trimmed.split(/\r?\n/).map(normalizeWhitespace).filter(Boolean);
      if (profile.requiredFields.length !== 1) {
        throw new Error(
          `Plain-line input is only available to one-field profiles. Use JSON, JSONL, YAML, CSV, or Markdown for ${profile.name}.`,
        );
      }
      parsed = lines.map((line) => ({ [profile.requiredFields[0]]: line }));
      warnings.push("Plain lines were mapped to the profile’s only required field.");
      break;
    }
  }

  assertBounded(parsed);
  const pack = wrapPack(parsed, profile);
  if (pack.records.length > MAX_RECORDS)
    throw new Error(
      `Pack contains ${pack.records.length.toLocaleString()} records; the maximum is ${MAX_RECORDS.toLocaleString()}.`,
    );
  return { format, pack, warnings };
}

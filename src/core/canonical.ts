import type { DataRecord, InfusionProfile } from "./types";

export function isPlainObject(value: unknown): value is DataRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function normalizeWhitespace(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ");
}

function normalizeStoredString(value: string): string {
  const normalized = value.normalize("NFKC").replace(/\r\n?/g, "\n");
  // Single-line scalar fields retain the original canonical whitespace behavior.
  // Multiline fields may contain Markdown, prompt indentation, or other formatting
  // where collapsing whitespace would destroy reusable content.
  return normalized.includes("\n") ? normalized : normalizeWhitespace(normalized);
}

export function normalizeIdentityValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) {
    return value.map(normalizeIdentityValue).filter(Boolean).sort().join("|");
  }
  if (isPlainObject(value)) {
    return stableStringify(value).toLowerCase();
  }
  return normalizeWhitespace(String(value))
    .toLowerCase()
    .replace(/[“”‘’]/g, "'")
    .replace(/[^\p{L}\p{N}._:+-]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}

export function getAtPath(record: DataRecord, path: string): unknown {
  return path.split(".").reduce<unknown>((current, part) => {
    if (!isPlainObject(current)) return undefined;
    return current[part];
  }, record);
}

export function setAtPath(record: DataRecord, path: string, value: unknown): void {
  const parts = path.split(".");
  let current = record;
  parts.forEach((part, index) => {
    if (index === parts.length - 1) {
      current[part] = value;
      return;
    }
    const next = current[part];
    if (!isPlainObject(next)) current[part] = {};
    current = current[part] as DataRecord;
  });
}

function canonicalizeInternal(value: unknown, unorderedPaths: Set<string>, path: string): unknown {
  if (typeof value === "string") return normalizeStoredString(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value === "boolean" || value === null) return value;
  if (value === undefined) return undefined;

  if (Array.isArray(value)) {
    const normalized = value
      .map((item, index) => canonicalizeInternal(item, unorderedPaths, `${path}[${index}]`))
      .filter((item) => item !== undefined);

    // Ordered arrays may represent steps, repeated values, or positional data.
    // Preserve them exactly after member normalization. Only profile-declared
    // set-like arrays are deduplicated and sorted for canonical identity.
    if (!unorderedPaths.has(path)) return normalized;

    const unique = [...new Map(normalized.map((item) => [stableStringify(item), item])).values()];
    unique.sort((left, right) => {
      const a = stableStringify(left);
      const b = stableStringify(right);
      return a < b ? -1 : a > b ? 1 : 0;
    });
    return unique;
  }

  if (isPlainObject(value)) {
    const result: DataRecord = {};
    for (const key of Object.keys(value).sort()) {
      const nextPath = path ? `${path}.${key}` : key;
      const normalized = canonicalizeInternal(value[key], unorderedPaths, nextPath);
      if (normalized !== undefined) result[key] = normalized;
    }
    return result;
  }

  return normalizeWhitespace(String(value));
}

export function canonicalizeRecord(record: DataRecord, profile: InfusionProfile): DataRecord {
  return canonicalizeInternal(record, new Set(profile.unorderedArrayFields), "") as DataRecord;
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const object = value as DataRecord;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(object[key])}`)
    .join(",")}}`;
}

export async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function buildIdentityKey(record: DataRecord, profile: InfusionProfile): string {
  const parts = profile.identityFields.map((field) => normalizeIdentityValue(getAtPath(record, field)));
  return `${profile.id}::${parts.join("::")}`;
}

export function displayNameFor(record: DataRecord, profile: InfusionProfile): string {
  const value = getAtPath(record, profile.displayField);
  if (typeof value === "string" && normalizeWhitespace(value)) return normalizeWhitespace(value);
  return (
    profile.identityFields
      .map((field) => String(getAtPath(record, field) ?? ""))
      .filter(Boolean)
      .join(" · ") || "Untitled record"
  );
}

export function valuesEqual(left: unknown, right: unknown): boolean {
  return stableStringify(left) === stableStringify(right);
}

export function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return normalizeWhitespace(value).length === 0;
  if (Array.isArray(value)) return value.length === 0;
  if (isPlainObject(value)) return Object.keys(value).length === 0;
  return false;
}

export function mergeMissingFields(existing: DataRecord, candidate: DataRecord): DataRecord {
  const merged: DataRecord = structuredClone(existing);
  for (const [key, value] of Object.entries(candidate)) {
    if (isEmptyValue(merged[key]) && !isEmptyValue(value)) {
      merged[key] = structuredClone(value);
      continue;
    }
    if (isPlainObject(merged[key]) && isPlainObject(value)) {
      merged[key] = mergeMissingFields(merged[key] as DataRecord, value);
    }
  }
  return merged;
}

export function randomId(prefix: string): string {
  return `${prefix}_${globalThis.crypto.randomUUID()}`;
}

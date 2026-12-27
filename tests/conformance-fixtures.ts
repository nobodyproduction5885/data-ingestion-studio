import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import type { DataRecord } from "../src/core/types";

export interface GoldenCase {
  id: string;
  input: unknown;
  schemaId?: string;
  profileId?: string;
  unorderedPaths?: string[];
  expected: {
    valid?: boolean;
    code?: string;
    path?: string;
    maxErrors?: number;
    canonical?: DataRecord;
    canonicalJson?: string;
    identityKey?: string;
    fingerprint?: string;
    statuses?: string[];
    codes?: string[];
  };
}
// Vitest's DOM environment rewrites import.meta URLs for browser assets.
// npm/Vitest run from the repository root in both local gates and CI.
const directory = resolve("fixtures/conformance/v1");
const manifest = JSON.parse(readFileSync(directory + "/manifest.json", "utf8")) as {
  version: number;
  caseCount: number;
  files: { category: string; file: string; sha256: string; caseIds: string[] }[];
};
const required: Record<string, string[]> = {
  schemas: ["valid"],
  canonical: ["canonical", "canonicalJson", "identityKey", "fingerprint"],
  decisions: ["statuses"],
  registry: ["code"],
};
export const golden: Record<string, GoldenCase[]> = {};
if (manifest.version !== 1) throw new Error("Conformance manifest version is unsupported.");
const listed = manifest.files.map((entry) => entry.file).sort();
const actual = readdirSync(directory)
  .filter((file) => file.endsWith(".json") && file !== "manifest.json")
  .sort();
if (JSON.stringify(listed) !== JSON.stringify(actual)) throw new Error("Conformance manifest file inventory is stale.");
const ids = new Set<string>();
for (const entry of manifest.files) {
  if (!required[entry.category] || golden[entry.category]) throw new Error("Unknown or repeated conformance category.");
  const bytes = readFileSync(directory + "/" + entry.file);
  if (createHash("sha256").update(bytes).digest("hex") !== entry.sha256) {
    throw new Error(`Stale conformance digest: ${entry.file}. Review expectations and update the manifest.`);
  }
  const cases = JSON.parse(bytes.toString("utf8")) as GoldenCase[];
  if (JSON.stringify(cases.map((item) => item.id)) !== JSON.stringify(entry.caseIds))
    throw new Error("Stale conformance case inventory.");
  for (const item of cases) {
    if (ids.has(item.id) || !item.expected || required[entry.category].some((key) => !(key in item.expected))) {
      throw new Error(`Missing expectations or duplicate conformance ID: ${item.id}`);
    }
    if (
      item.expected.valid === false &&
      (typeof item.expected.code !== "string" || typeof item.expected.path !== "string")
    ) {
      throw new Error(`Missing failure expectation: ${item.id}`);
    }
    ids.add(item.id);
  }
  golden[entry.category] = cases;
}
if (ids.size !== manifest.caseCount || Object.keys(golden).length !== Object.keys(required).length) {
  throw new Error("Conformance manifest count/categories are stale.");
}

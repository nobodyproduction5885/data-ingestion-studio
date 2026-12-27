import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import type { ErrorObject } from "ajv";
import schema0 from "../../schemas/infusion-pack.v1.schema.json" with { type: "json" };
import schema1 from "../../schemas/infusion-profile.v1.schema.json" with { type: "json" };
import schema2 from "../../schemas/record-texas-species-reference.v1.schema.json" with { type: "json" };
import schema3 from "../../schemas/record-prompt-vault-prompt.v1.schema.json" with { type: "json" };
import schema4 from "../../schemas/record-true-false-assessment-question.v1.schema.json" with { type: "json" };
import schema5 from "../../schemas/record-planner-template.v1.schema.json" with { type: "json" };
import schema6 from "../../schemas/record-ontology-term.v1.schema.json" with { type: "json" };
import schema7 from "../../schemas/record-knowledge-article.v1.schema.json" with { type: "json" };
import schema8 from "../../schemas/workspace-backup.v1.schema.json" with { type: "json" };
import backupV2Schema from "../../schemas/workspace-backup.v2.schema.json" with { type: "json" };
import schema9 from "../../schemas/preview-result.v1.schema.json" with { type: "json" };
import schema10 from "../../schemas/persisted-preview.v1.schema.json" with { type: "json" };
import schema11 from "../../schemas/apply-by-digest-request.v1.schema.json" with { type: "json" };
import schema12 from "../../schemas/apply-receipt.v1.schema.json" with { type: "json" };
import adapter0 from "../../schemas/target-adapter/target-capabilities.v1.schema.json" with { type: "json" };
import adapter1 from "../../schemas/target-adapter/catalog-manifest-request.v1.schema.json" with { type: "json" };
import adapter2 from "../../schemas/target-adapter/catalog-manifest-page.v1.schema.json" with { type: "json" };
import adapter3 from "../../schemas/target-adapter/reviewed-target-apply-request.v1.schema.json" with { type: "json" };
import adapter4 from "../../schemas/target-adapter/target-apply-receipt.v1.schema.json" with { type: "json" };
import adapter5 from "../../schemas/target-adapter/target-adapter-failure.v1.schema.json" with { type: "json" };
import adapter6 from "../../schemas/target-adapter/target-adapter-result.v1.schema.json" with { type: "json" };
import briefSchema from "../../schemas/generation-brief.v1.schema.json" with { type: "json" };
import sessionSchema from "../../schemas/review-session.v1.schema.json" with { type: "json" };
import handoffSchema from "../../schemas/reviewed-handoff.v1.schema.json" with { type: "json" };

// Only these checked-in documents can be compiled. Imported outputSchema
// values remain data, never registered schemas or executable extensions.
const documents = [
  schema0,
  schema1,
  schema2,
  schema3,
  schema4,
  schema5,
  schema6,
  schema7,
  schema8,
  backupV2Schema,
  schema9,
  schema10,
  schema11,
  schema12,
  adapter0,
  adapter1,
  adapter2,
  adapter3,
  adapter4,
  adapter5,
  adapter6,
  briefSchema,
  sessionSchema,
  handoffSchema,
] as const;
export const TARGET_SCHEMA_IDS = Object.freeze({
  capabilities: adapter0.$id,
  manifestRequest: adapter1.$id,
  manifest: adapter2.$id,
  request: adapter3.$id,
  receipt: adapter4.$id,
  failure: adapter5.$id,
  result: adapter6.$id,
});
export const SCHEMA_IDS = Object.freeze({
  pack: schema0.$id,
  profile: schema1.$id,
  backup: schema8.$id,
  backupV2: backupV2Schema.$id,
  preview: schema9.$id,
  persistedPreview: schema10.$id,
  applyRequest: schema11.$id,
  receipt: schema12.$id,
  generationBrief: briefSchema.$id,
  reviewSession: sessionSchema.$id,
  reviewedHandoff: handoffSchema.$id,
});
export const RECORD_SCHEMA_IDS: Readonly<Record<string, string>> = Object.freeze({
  "texas-species-reference": schema2.$id,
  "prompt-vault-prompt": schema3.$id,
  "true-false-assessment-question": schema4.$id,
  "planner-template": schema5.$id,
  "ontology-term": schema6.$id,
  "knowledge-article": schema7.$id,
});
export const ACTIVE_SCHEMA_IDS = Object.freeze(documents.map((schema) => schema.$id));
export const MAX_SCHEMA_ERRORS = 1;
export const MAX_SCHEMA_PATH_LENGTH = 256;
export const MAX_SCHEMA_MESSAGE_LENGTH = 160;
export const MAX_SCHEMA_DEPTH = 64;
export const MAX_SCHEMA_NODES = 1_000_000;

export interface SchemaValidationIssue {
  code: string;
  schemaId: string;
  instancePath: string;
  keyword: string;
  message: string;
}

// Inspection only: this function cannot register or compile supplied schemas.
// Future checked-in schema edits must pass this guard before reaching Ajv.
export function assertLocalSchemaReferences(schemas: readonly unknown[]): void {
  const ids = new Set(schemas.map((schema) => (schema as { $id?: string }).$id));
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (key === "$ref" || key === "$dynamicRef") {
        if (typeof child !== "string" || (!child.startsWith("#") && !ids.has(child.split("#")[0]))) {
          throw new Error("schema_reference_unregistered: only explicit local registry references are permitted.");
        }
      }
      visit(child);
    }
  };
  schemas.forEach(visit);
}
assertLocalSchemaReferences(documents);
const ajv = new Ajv2020({
  strict: true,
  allErrors: false,
  validateFormats: true,
  ownProperties: true,
  coerceTypes: false,
  useDefaults: false,
  removeAdditional: false,
  // No loadSchema, $data, custom keywords, or caller-provided options.
});
addFormats(ajv, { formats: ["date-time", "uri"], keywords: false, mode: "full" });
for (const schema of documents) ajv.addSchema(schema);
const validators = new Map(
  documents.map((schema) => {
    const validator = ajv.getSchema(schema.$id);
    if (!validator) throw new Error("schema_registry_incomplete");
    return [schema.$id, validator] as const;
  }),
);
const messages: Readonly<Record<string, string>> = {
  type: "Value has an invalid type.",
  required: "A required field is missing.",
  additionalProperties: "Unexpected field is not part of this contract.",
  const: "Unsupported contract kind or schema version.",
  enum: "Value is not supported by this contract.",
  format: "Expected a valid date-time or URI format.",
  pattern: "Value does not match the required pattern.",
  minLength: "String must not be empty.",
  maxLength: "String exceeds the contract length limit.",
  minItems: "Array has too few items.",
  maxItems: "Array exceeds the contract item limit.",
  uniqueItems: "Array contains duplicate values.",
  minimum: "Number is below the permitted minimum.",
  maximum: "Number exceeds the permitted maximum.",
  anyOf: "Value does not match an allowed structure.",
  oneOf: "Value must match exactly one allowed structure.",
  dependentRequired: "A related required field is missing.",
};
function issue(schemaId: string, keyword: string, instancePath: string, message: string): SchemaValidationIssue {
  return {
    code: `schema_${keyword}`,
    schemaId: schemaId.slice(0, 256),
    instancePath: instancePath.slice(0, MAX_SCHEMA_PATH_LENGTH),
    keyword,
    message: message.slice(0, MAX_SCHEMA_MESSAGE_LENGTH),
  };
}
function normalizeError(schemaId: string, error: ErrorObject): SchemaValidationIssue {
  let path = error.instancePath;
  const property =
    error.keyword === "required"
      ? error.params.missingProperty
      : error.keyword === "additionalProperties"
        ? error.params.additionalProperty
        : undefined;
  if (typeof property === "string") path += "/" + property.replace(/~/g, "~0").replace(/\//g, "~1");
  return issue(schemaId, error.keyword, path, messages[error.keyword] ?? "Value does not conform to the schema.");
}
function checkBounds(value: unknown): boolean {
  let nodes = 0;
  const visit = (current: unknown, depth: number): boolean => {
    if (++nodes > MAX_SCHEMA_NODES || depth > MAX_SCHEMA_DEPTH) return false;
    if (current && typeof current === "object") {
      for (const child of Object.values(current)) if (!visit(child, depth + 1)) return false;
    }
    return true;
  };
  return visit(value, 0);
}
export function validateSchema(schemaId: string, value: unknown): SchemaValidationIssue[] {
  const validator = validators.get(schemaId);
  if (!validator) return [issue(schemaId, "unregistered", "", "Schema ID is not registered locally.")];
  if (!checkBounds(value))
    return [issue(schemaId, "resource_limit", "", "Input exceeds schema nesting or node limits.")];
  if (validator(value)) return [];
  // Short-circuit validation avoids collecting all failures. Independently cap
  // the public diagnostics; Ajv internals and input values never escape.
  return (validator.errors ?? []).slice(0, MAX_SCHEMA_ERRORS).map((error) => normalizeError(schemaId, error));
}
export class SchemaValidationError extends Error {
  readonly code = "schema_validation_failed";
  readonly errors: readonly SchemaValidationIssue[];
  constructor(errors: SchemaValidationIssue[]) {
    super(errors.map((error) => `${error.code} at ${error.instancePath || "/"}: ${error.message}`).join(" "));
    this.name = "SchemaValidationError";
    this.errors = Object.freeze(errors.map((error) => Object.freeze({ ...error })));
  }
}
export function assertSchema(schemaId: string, value: unknown): void {
  const errors = validateSchema(schemaId, value);
  if (errors.length) throw new SchemaValidationError(errors);
}

import species from "../../profiles/texas-species-reference.v1.json" with { type: "json" };
import prompts from "../../profiles/prompt-vault-prompt.v1.json" with { type: "json" };
import assessments from "../../profiles/true-false-assessment-question.v1.json" with { type: "json" };
import planners from "../../profiles/planner-template.v1.json" with { type: "json" };
import ontology from "../../profiles/ontology-term.v1.json" with { type: "json" };
import articles from "../../profiles/knowledge-article.v1.json" with { type: "json" };
import { getAtPath, normalizeIdentityValue } from "./canonical";
import { freezeJson } from "./immutable";
import { assertSchema, RECORD_SCHEMA_IDS, SCHEMA_IDS } from "./schema-validation";
import type { ProfileDocument } from "./types";

// Only this explicit, reviewed list is loaded by the application. No discovery,
// data-driven imports, remote resources or arbitrary user-installed profiles.
const documents = [species, prompts, assessments, planners, ontology, articles];

export function createProfileRegistry(input: readonly unknown[]) {
  const byVersion = new Map<string, ProfileDocument>();
  const byId = new Map<string, ProfileDocument[]>();
  const profiles = input.map((document) => {
    assertSchema(SCHEMA_IDS.profile, document);
    const profile = structuredClone(document) as ProfileDocument;
    const key = JSON.stringify([profile.id, profile.version]);
    if (byVersion.has(key)) throw new Error("profile_duplicate_id_version");
    if (!Object.values(RECORD_SCHEMA_IDS).includes(profile.recordSchemaId)) {
      throw new Error("profile_record_schema_unregistered");
    }
    const fieldLists = [
      profile.requiredFields,
      profile.protectedFields,
      profile.volatileFields,
      profile.evidenceRequiredFields,
      profile.aliasFields,
      [profile.displayField],
    ];
    if (
      fieldLists.flat().some((field) => !profile.allowedFields.includes(field)) ||
      profile.allowedFields.some((field) =>
        profile.forbiddenFields.some((blocked) => blocked.toLowerCase() === field.toLowerCase()),
      )
    ) {
      throw new Error("profile_field_policy_invalid");
    }
    if (
      !profile.identityFields.length ||
      profile.identityFields.some(
        (field) =>
          !/^[A-Za-z][A-Za-z0-9_]*$/.test(field) ||
          !profile.requiredFields.includes(field) ||
          !profile.protectedFields.includes(field) ||
          !profile.allowedFields.includes(field) ||
          typeof getAtPath(profile.exampleRecord, field) !== "string" ||
          !normalizeIdentityValue(getAtPath(profile.exampleRecord, field)) ||
          normalizeIdentityValue(getAtPath(profile.exampleRecord, field)).includes("::"),
      )
    ) {
      throw new Error("profile_identity_policy_invalid");
    }
    if (profile.adapter && profile.adapter.targetApp !== profile.app)
      throw new Error("profile_adapter_target_mismatch");
    assertSchema(profile.recordSchemaId, profile.exampleRecord);
    freezeJson(profile);
    byVersion.set(key, profile);
    byId.set(profile.id, [...(byId.get(profile.id) ?? []), profile]);
    return profile;
  });
  return Object.freeze({
    profiles: freezeJson(profiles),
    get(id: string, version?: string): ProfileDocument {
      const versions = byId.get(id) ?? [];
      if (version === undefined && versions.length > 1) throw new Error("profile_version_required");
      const profile = version === undefined ? versions[0] : byVersion.get(JSON.stringify([id, version]));
      if (!profile) throw new Error(`Unknown infusion profile: ${id}${version === undefined ? "" : `@${version}`}`);
      return profile;
    },
  });
}

const registry = createProfileRegistry(documents);
export const BUILTIN_PROFILES = registry.profiles;
// Compatibility lookup view; mutation of a caller-cast Map cannot affect registry lookup.
export const PROFILE_BY_ID: ReadonlyMap<string, ProfileDocument> = new Map(
  BUILTIN_PROFILES.map((profile) => [profile.id, profile]),
);
export const getProfile = registry.get;

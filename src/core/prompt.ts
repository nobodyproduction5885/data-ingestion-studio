import { stableStringify } from "./canonical";
import type { CatalogRecord, InfusionProfile } from "./types";

function compactIdentityManifest(profile: InfusionProfile, records: CatalogRecord[], limit: number): string[] {
  return records
    .filter((record) => record.profileId === profile.id)
    .slice(0, limit)
    .map((record) => record.identityKey.replace(`${profile.id}::`, ""));
}

export function buildLlmRequest(
  profile: InfusionProfile,
  catalog: CatalogRecord[],
  options: { maxRecords?: number; manifestLimit?: number } = {},
): string {
  const maxRecords = options.maxRecords ?? 50;
  const identities = compactIdentityManifest(profile, catalog, options.manifestLimit ?? 200);
  const fieldLines = profile.allowedFields
    .map(
      (field) =>
        `- ${field}${profile.requiredFields.includes(field) ? " (required)" : ""}: ${profile.fieldDescriptions[field] ?? "Profile-defined field."}`,
    )
    .join("\n");
  const existing = identities.length > 0 ? identities.map((identity) => `- ${identity}`).join("\n") : "- None supplied";

  return `Create an LLM Data Infusion Pack for profile ${profile.id}@${profile.version}.

Return ONLY valid JSON. The root object must use this exact envelope:
{
  "kind": "nw.infusion-pack",
  "schemaVersion": "1.0",
  "target": {
    "app": ${JSON.stringify(profile.app)},
    "profile": ${JSON.stringify(profile.id)},
    "profileVersion": ${JSON.stringify(profile.version)}
  },
  "source": {
    "kind": "llm",
    "generator": "<model/provider name>",
    "generatedAt": "<ISO-8601 timestamp>",
    "verification": "unverified"
  },
  "records": [
    {
      "recordType": ${JSON.stringify(profile.recordType)},
      "operation": "add",
      "data": { ... },
      "evidence": []
    }
  ]
}

Generate no more than ${maxRecords} records.
Trust tier: ${profile.trustTier}.
Minimum application usefulness threshold: ${profile.minUsefulnessScore}/100.

Accepted fields:
${fieldLines}

Identity fields:
${profile.identityFields.map((field) => `- ${field}`).join("\n")}

Forbidden fields:
${profile.forbiddenFields.length ? profile.forbiddenFields.map((field) => `- ${field}`).join("\n") : "- None beyond credentials and personal data"}

Rules:
${profile.promptInstructions.map((instruction) => `- ${instruction}`).join("\n")}
- Do not include credentials, authentication tokens, private keys, email addresses, phone numbers, payment data, or user-specific records.
- Do not claim that LLM confidence is source evidence.
- Use null or omit a field instead of guessing.
- Preserve source identifiers and dates when evidence is available.
- Do not delete or replace existing records. Use add or enrich_missing_fields only.
- Avoid the existing canonical identities below, except when genuinely enriching missing fields.

Existing identity manifest:
${existing}

Valid data example:
${JSON.stringify(profile.exampleRecord, null, 2)}

Before returning JSON, check that every record has all required and identity fields, uses only accepted fields, and contains no duplicate identity within the pack.`;
}

export function buildProfileContract(profile: InfusionProfile): string {
  return stableStringify({
    id: profile.id,
    version: profile.version,
    app: profile.app,
    recordType: profile.recordType,
    trustTier: profile.trustTier,
    identityFields: profile.identityFields,
    aliasFields: profile.aliasFields,
    requiredFields: profile.requiredFields,
    allowedFields: profile.allowedFields,
    forbiddenFields: profile.forbiddenFields,
    volatileFields: profile.volatileFields,
    evidenceRequiredFields: profile.evidenceRequiredFields,
    minUsefulnessScore: profile.minUsefulnessScore,
  });
}

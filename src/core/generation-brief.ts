import { sha256Hex, stableStringify } from "./canonical";
import { freezeJson } from "./immutable";
import { getProfile } from "./profiles";
import { buildLlmRequest } from "./prompt";
import { assertSchema, SCHEMA_IDS } from "./schema-validation";
import { scanForSensitiveData } from "./security";
import type { CatalogRecord, InfusionPack, InfusionProfile } from "./types";

export interface GenerationBrief {
  kind: "nw.infusion-generation-brief";
  schemaVersion: "1.0";
  target: InfusionPack["target"];
  recordType: string;
  recordSchemaId: string;
  adapter?: InfusionProfile["adapter"];
  profileDigest: string;
  instructions: string;
  exampleRecord: Record<string, unknown>;
  existingStudioIdentityKeys: string[];
  limits: { maxRecords: number; manifestLimit: number };
  expectedOutput: "nw.infusion-pack@1.0";
  generationBriefDigest: string;
}

export async function buildGenerationBrief(
  inputProfile: InfusionProfile,
  catalog: CatalogRecord[],
  options: { maxRecords?: number; manifestLimit?: number } = {},
): Promise<GenerationBrief> {
  // Use the exact reviewed registry definition, not a caller-modified profile.
  const profile = getProfile(inputProfile.id, inputProfile.version);
  if (stableStringify(profile) !== stableStringify(inputProfile)) throw new Error("generation_profile_mismatch");
  const limits = { maxRecords: options.maxRecords ?? 50, manifestLimit: options.manifestLimit ?? 200 };
  if (
    !Number.isInteger(limits.maxRecords) ||
    limits.maxRecords < 1 ||
    limits.maxRecords > 10000 ||
    !Number.isInteger(limits.manifestLimit) ||
    limits.manifestLimit < 0 ||
    limits.manifestLimit > 200
  )
    throw new Error("generation_limits_invalid");
  const identities = [
    ...new Set(
      catalog
        .filter((record) => record.profileId === profile.id && record.profileVersion === profile.version)
        .map((record) => record.identityKey),
    ),
  ]
    .sort()
    .slice(0, limits.manifestLimit);
  if (
    identities.some((identity) => !identity.startsWith(profile.id + "::")) ||
    scanForSensitiveData(identities).length ||
    scanForSensitiveData(profile.exampleRecord).length
  ) {
    throw new Error("generation_manifest_invalid_or_sensitive");
  }
  // buildLlmRequest reads only profileId/identityKey. Never pass private catalog data.
  const manifest = identities.map((identityKey) => ({ profileId: profile.id, identityKey })) as CatalogRecord[];
  const material: Omit<GenerationBrief, "generationBriefDigest"> = {
    kind: "nw.infusion-generation-brief",
    schemaVersion: "1.0",
    target: { app: profile.app, profile: profile.id, profileVersion: profile.version },
    recordType: profile.recordType,
    recordSchemaId: profile.recordSchemaId,
    ...(profile.adapter ? { adapter: structuredClone(profile.adapter) } : {}),
    profileDigest: await sha256Hex(stableStringify(profile)),
    instructions: buildLlmRequest(profile, manifest, limits),
    exampleRecord: structuredClone(profile.exampleRecord),
    existingStudioIdentityKeys: identities,
    limits,
    expectedOutput: "nw.infusion-pack@1.0",
  };
  const brief = { ...material, generationBriefDigest: await sha256Hex(stableStringify(material)) };
  await assertGenerationBriefDigest(brief);
  return freezeJson(brief);
}

export async function assertGenerationBriefDigest(input: GenerationBrief): Promise<void> {
  assertSchema(SCHEMA_IDS.generationBrief, input);
  const brief = structuredClone(input);
  const { generationBriefDigest, ...material } = brief;
  const profile = getProfile(brief.target.profile, brief.target.profileVersion);
  if (
    brief.target.app !== profile.app ||
    brief.recordType !== profile.recordType ||
    brief.recordSchemaId !== profile.recordSchemaId ||
    stableStringify(brief.adapter) !== stableStringify(profile.adapter) ||
    brief.profileDigest !== (await sha256Hex(stableStringify(profile))) ||
    stableStringify(brief.exampleRecord) !== stableStringify(profile.exampleRecord) ||
    brief.existingStudioIdentityKeys.length > brief.limits.manifestLimit ||
    stableStringify(brief.existingStudioIdentityKeys) !==
      stableStringify([...brief.existingStudioIdentityKeys].sort()) ||
    brief.existingStudioIdentityKeys.some((id) => !id.startsWith(profile.id + "::")) ||
    scanForSensitiveData(brief.existingStudioIdentityKeys).length
  )
    throw new Error("generation_binding_mismatch");
  if (generationBriefDigest !== (await sha256Hex(stableStringify(material))))
    throw new Error("generation_brief_digest_mismatch");
}

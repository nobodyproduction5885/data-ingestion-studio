import type { InfusionPack, InfusionProfile } from "../core/types";

const packs: Record<string, InfusionPack> = {
  "texas-species-reference": {
    kind: "nw.infusion-pack",
    schemaVersion: "1.0",
    target: {
      app: "app-identification-fish / future animal catalog",
      profile: "texas-species-reference",
      profileVersion: "1.0",
    },
    source: {
      kind: "llm",
      generator: "Example model",
      generatedAt: "2026-08-15T18:00:00Z",
      verification: "unverified",
      promptDigest: "sha256:example",
    },
    records: [
      {
        recordType: "species",
        operation: "enrich_missing_fields",
        data: {
          scientificName: "Lynx rufus",
          commonName: "Bobcat",
          alternateNames: ["Red lynx"],
          taxonomicClass: "Mammalia",
          taxonomicOrder: "Carnivora",
          taxonomicFamily: "Felidae",
          habitatTags: ["woodland", "scrubland"],
          texasRegions: ["Piney Woods", "Edwards Plateau"],
          description: "A medium-sized native felid found across a broad range of Texas habitats.",
          externalIds: { itis: "180581" },
        },
        evidence: [
          {
            provider: "Illustrative example",
            note: "Verify against an authoritative taxonomic source before production use.",
          },
        ],
      },
      {
        recordType: "species",
        operation: "add",
        data: {
          scientificName: "Procyon lotor",
          commonName: "Raccoon",
          alternateNames: ["Common raccoon"],
          taxonomicClass: "Mammalia",
          taxonomicOrder: "Carnivora",
          taxonomicFamily: "Procyonidae",
          habitatTags: ["woodland", "wetland", "urban"],
          texasRegions: ["Piney Woods", "Gulf Prairies and Marshes"],
          description: "A highly adaptable nocturnal mammal with a distinctive facial mask and dexterous forepaws.",
        },
        evidence: [{ provider: "Illustrative example", note: "Demonstration content only." }],
      },
      {
        recordType: "species",
        operation: "add",
        data: {
          scientificName: "Procyon lotor",
          commonName: "Raccoon",
          taxonomicClass: "Mammalia",
          description:
            "Conflicting duplicate identity included intentionally to demonstrate pack-level conflict detection.",
        },
        evidence: [],
      },
    ],
  },
  "prompt-vault-prompt": {
    kind: "nw.infusion-pack",
    schemaVersion: "1.0",
    target: { app: "app-prompt-vault", profile: "prompt-vault-prompt", profileVersion: "1.0" },
    source: {
      kind: "llm",
      generator: "Example model",
      generatedAt: "2026-08-15T18:00:00Z",
      verification: "unverified",
    },
    records: [
      {
        recordType: "prompt",
        operation: "add",
        data: {
          namespace: "data-infusion",
          slug: "generate-ontology-pack",
          title: "Generate an Ontology Infusion Pack",
          body: "Generate namespaced ontology terms and typed relationships that conform to the supplied schema. Keep aliases equivalent and omit unsupported relationships.",
          category: "Data Infusion",
          tags: ["ontology", "graph", "schema"],
          variables: [
            { name: "namespace", required: true, description: "Target domain namespace" },
            { name: "seed_terms", required: false, description: "Optional seed concepts" },
          ],
          semanticVersion: "1.0.0",
        },
        evidence: [],
      },
      {
        recordType: "prompt",
        operation: "add",
        data: {
          namespace: "data-infusion",
          slug: "generate-reference-pack",
          title: "Generate a Reference Infusion Pack",
          body: "Generate records that conform exactly to the supplied profile. Omit unknown fields, use null instead of guessing, and include source evidence for volatile facts.",
          category: "Data Infusion",
          tags: ["schema", "reference-data"],
          variables: [{ name: "profile_schema", required: true }],
          semanticVersion: "1.0.0",
        },
        evidence: [],
      },
    ],
  },
  "true-false-assessment-question": {
    kind: "nw.infusion-pack",
    schemaVersion: "1.0",
    target: { app: "app-true-false-processor", profile: "true-false-assessment-question", profileVersion: "1.0" },
    source: {
      kind: "curated",
      sourceName: "Example project-health definitions",
      generatedAt: "2026-08-15T18:00:00Z",
      verification: "reviewed",
    },
    records: [
      {
        recordType: "assessment-question",
        operation: "add",
        data: {
          packId: "project-health",
          packVersion: "1.1.0",
          questionId: "next-action-visible",
          prompt: "The next concrete action for this project is visible and unambiguous.",
          description: "Checks whether execution can proceed without first rediscovering the immediate step.",
          primaryMeasureId: "project-momentum-readiness",
          secondaryMeasureIds: ["project-clarity"],
          truePoints: 2,
          falsePoints: -2,
          contributionRationale: "A visible next action reduces execution friction and supports near-term momentum.",
          trueExplanation: "The project has an actionable immediate step.",
          falseExplanation: "The project requires clarification before direct execution can continue.",
          tags: ["project", "momentum", "clarity"],
          temporalClass: "current-state",
          cadenceDays: 7,
          limitations: "This does not establish that the selected action is strategically optimal.",
        },
        evidence: [],
      },
    ],
  },
  "planner-template": {
    kind: "nw.infusion-pack",
    schemaVersion: "1.0",
    target: { app: "app-planner-aido / App-Planner-Buckets", profile: "planner-template", profileVersion: "1.0" },
    source: {
      kind: "llm",
      generator: "Example model",
      generatedAt: "2026-08-15T18:00:00Z",
      verification: "unverified",
    },
    records: [
      {
        recordType: "planner-template",
        operation: "add",
        data: {
          namespace: "data-products",
          templateId: "source-backed-import",
          version: "1.0.0",
          title: "Source-Backed Data Import",
          description: "A reusable workflow for acquiring, normalizing, reviewing, and activating reference data.",
          buckets: [
            { id: "source", title: "Source" },
            { id: "normalize", title: "Normalize" },
            { id: "review", title: "Review" },
            { id: "activate", title: "Activate" },
          ],
          tasks: [
            {
              id: "identify-authority",
              bucketId: "source",
              title: "Identify the authoritative or curated source",
              dependsOn: [],
            },
            {
              id: "capture-vintage",
              bucketId: "source",
              title: "Record source identity and vintage",
              dependsOn: ["identify-authority"],
            },
            {
              id: "map-schema",
              bucketId: "normalize",
              title: "Map source fields to the infusion profile",
              dependsOn: ["capture-vintage"],
            },
            {
              id: "preview",
              bucketId: "review",
              title: "Preview duplicates, conflicts, and missing evidence",
              dependsOn: ["map-schema"],
            },
            {
              id: "apply",
              bucketId: "activate",
              title: "Apply the exact reviewed preview digest",
              dependsOn: ["preview"],
            },
          ],
          labels: ["data", "provenance", "review"],
          limitations: "Current or high-stakes facts still require source-specific validation.",
        },
        evidence: [],
      },
    ],
  },
  "ontology-term": {
    kind: "nw.infusion-pack",
    schemaVersion: "1.0",
    target: {
      app: "Haive Lexicon / domain-vocabulary infusion engine",
      profile: "ontology-term",
      profileVersion: "1.0",
    },
    source: {
      kind: "llm",
      generator: "Example model",
      generatedAt: "2026-08-15T18:00:00Z",
      verification: "unverified",
    },
    records: [
      {
        recordType: "ontology-term",
        operation: "add",
        data: {
          namespace: "llm.context",
          term: "context extractor",
          aliases: ["semantic trigger"],
          definition:
            "A selected term or structure intended to activate a relevant region of model knowledge during inference.",
          categories: ["prompting", "retrieval"],
          relationships: [
            { type: "related_to", targetNamespace: "llm.context", targetTerm: "domain vocabulary" },
            { type: "contrasts_with", targetNamespace: "llm.context", targetTerm: "keyword stuffing" },
          ],
          language: "en",
          notes: "Use as an experimental prompt-design concept rather than a guaranteed model-memory mechanism.",
        },
        evidence: [],
      },
      {
        recordType: "ontology-term",
        operation: "enrich_missing_fields",
        data: {
          namespace: "finance.corporate",
          term: "working capital",
          aliases: ["net working capital"],
          definition: "Current operating assets less current operating liabilities.",
          categories: ["liquidity", "operations"],
          relationships: [
            { type: "related_to", targetNamespace: "finance.corporate", targetTerm: "cash conversion cycle" },
          ],
          language: "en",
        },
        evidence: [],
      },
    ],
  },
  "knowledge-article": {
    kind: "nw.infusion-pack",
    schemaVersion: "1.0",
    target: { app: "app-knowledge-base", profile: "knowledge-article", profileVersion: "1.0" },
    source: {
      kind: "curated",
      sourceName: "Infusion Studio documentation",
      generatedAt: "2026-08-15T18:00:00Z",
      verification: "reviewed",
    },
    records: [
      {
        recordType: "knowledge-article",
        operation: "add",
        data: {
          namespace: "data-infusion",
          slug: "preview-before-apply",
          title: "Why Data Imports Need Preview Before Apply",
          summary: "Preview separates candidate generation from authoritative application state.",
          content:
            "A preview should normalize candidate records, resolve identities, find exact and probable duplicates, expose field-level conflicts, calculate usefulness, and bind the result to a workspace revision. Apply should require the exact reviewed digest and fail if the workspace changed.",
          tags: ["imports", "transactions", "governance"],
          section: "Operating Model",
          language: "en",
          limitations: "A preview improves control but does not establish that source content is factually correct.",
        },
        evidence: [],
      },
    ],
  },
};

export function samplePackFor(profile: InfusionProfile): string {
  const pack = packs[profile.id];
  if (!pack) throw new Error(`No sample pack is available for ${profile.id}.`);
  return JSON.stringify(pack, null, 2);
}

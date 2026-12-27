import { useMemo, useState } from "react";
import { ClipboardCopy, Fingerprint, ShieldAlert } from "lucide-react";
import { buildLlmRequest } from "../core/prompt";
import type { CatalogRecord, InfusionProfile } from "../core/types";
import { JsonViewer } from "./JsonViewer";
import { TrustBadge } from "./StatusBadge";

export function ProfilesView({
  profiles,
  catalog,
  onNotice,
}: {
  profiles: InfusionProfile[];
  catalog: CatalogRecord[];
  onNotice: (message: string) => void;
}) {
  const [selectedId, setSelectedId] = useState(profiles[0].id);
  const selected = useMemo(
    () => profiles.find((profile) => profile.id === selectedId) ?? profiles[0],
    [profiles, selectedId],
  );

  const copyPrompt = async () => {
    await navigator.clipboard.writeText(buildLlmRequest(selected, catalog));
    onNotice(`Copied the ${selected.name} LLM request.`);
  };

  return (
    <div className="profiles-layout">
      <aside className="profile-list-panel">
        <div className="section-title-row">
          <div>
            <h2>Built-in profiles</h2>
            <p>{profiles.length} app-owned contracts</p>
          </div>
        </div>
        <div className="profile-list">
          {profiles.map((profile) => (
            <button
              key={profile.id}
              type="button"
              className={selected.id === profile.id ? "active" : ""}
              onClick={() => setSelectedId(profile.id)}
            >
              <span>{profile.recordType}</span>
              <strong>{profile.name}</strong>
              <small>{profile.app}</small>
            </button>
          ))}
        </div>
      </aside>

      <section className="profile-detail-panel">
        <div className="profile-hero">
          <div>
            <div className="profile-hero-meta">
              <TrustBadge tier={selected.trustTier} />
              <code>
                {selected.id}@{selected.version}
              </code>
            </div>
            <h2>{selected.name}</h2>
            <p>{selected.description}</p>
          </div>
          <button className="primary-button" type="button" onClick={() => void copyPrompt()}>
            <ClipboardCopy size={17} /> Copy LLM request
          </button>
        </div>

        <div className="profile-policy-grid">
          <div>
            <Fingerprint size={19} />
            <span>Identity</span>
            <strong>{selected.identityFields.join(" + ")}</strong>
            <small>Display: {selected.displayField}</small>
          </div>
          <div>
            <ShieldAlert size={19} />
            <span>Usefulness gate</span>
            <strong>{selected.minUsefulnessScore}/100</strong>
            <small>{selected.trustTier} trust tier</small>
          </div>
          <div>
            <span className="policy-count">{selected.requiredFields.length}</span>
            <span>Required</span>
            <strong>{selected.requiredFields.join(", ")}</strong>
          </div>
          <div>
            <span className="policy-count">{selected.protectedFields.length}</span>
            <span>Protected</span>
            <strong>{selected.protectedFields.join(", ") || "None"}</strong>
          </div>
        </div>

        <div className="profile-columns">
          <div className="profile-fields-panel">
            <h3>Accepted fields</h3>
            <div className="field-definition-list">
              {selected.allowedFields.map((field) => (
                <div key={field}>
                  <div>
                    <code>{field}</code>
                    {selected.requiredFields.includes(field) && <span>required</span>}
                    {selected.volatileFields.includes(field) && <span className="volatile">volatile</span>}
                  </div>
                  <p>{selected.fieldDescriptions[field] ?? "Profile-defined structured field."}</p>
                </div>
              ))}
            </div>
          </div>
          <div className="profile-rules-panel">
            <h3>Generation rules</h3>
            <ol>
              {selected.promptInstructions.map((rule) => (
                <li key={rule}>{rule}</li>
              ))}
            </ol>
            <h3>Forbidden fields</h3>
            <div className="forbidden-field-list">
              {selected.forbiddenFields.map((field) => (
                <code key={field}>{field}</code>
              ))}
            </div>
            <h3>Valid record example</h3>
            <JsonViewer value={selected.exampleRecord} compact />
          </div>
        </div>
      </section>
    </div>
  );
}

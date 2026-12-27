import { useMemo, useState, type ChangeEvent } from "react";
import { Download, Search, ShieldCheck } from "lucide-react";
import type { CatalogRecord, InfusionProfile } from "../core/types";
import { JsonViewer } from "./JsonViewer";
import { VerificationBadge } from "./StatusBadge";

function downloadJson(filename: string, value: unknown): void {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function CatalogView({ catalog, profiles }: { catalog: CatalogRecord[]; profiles: InfusionProfile[] }) {
  const [profileId, setProfileId] = useState("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(catalog[0]?.id ?? null);
  const filtered = useMemo(
    () =>
      catalog.filter((record) => {
        const profileMatch = profileId === "all" || record.profileId === profileId;
        const queryMatch =
          !query ||
          `${record.displayName} ${record.identityKey} ${JSON.stringify(record.data)}`
            .toLocaleLowerCase()
            .includes(query.toLocaleLowerCase());
        return profileMatch && queryMatch;
      }),
    [catalog, profileId, query],
  );
  const selected = catalog.find((record) => record.id === selectedId) ?? filtered[0] ?? null;

  return (
    <div className="catalog-page">
      <section className="catalog-toolbar">
        <div className="search-control wide">
          <Search size={17} />
          <input
            value={query}
            onChange={(event: ChangeEvent<HTMLInputElement>) => setQuery(event.target.value)}
            placeholder="Search identity, title, tags, or content"
          />
        </div>
        <select
          value={profileId}
          onChange={(event: ChangeEvent<HTMLSelectElement>) => setProfileId(event.target.value)}
          aria-label="Filter by profile"
        >
          <option value="all">All profiles</option>
          {profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name}
            </option>
          ))}
        </select>
        <button
          className="secondary-button"
          type="button"
          onClick={() =>
            downloadJson("infusion-catalog-export.json", {
              kind: "nw.infusion-catalog-export",
              schemaVersion: "1.0",
              exportedAt: new Date().toISOString(),
              records: filtered,
            })
          }
        >
          <Download size={17} /> Export view
        </button>
      </section>

      <section className="catalog-layout">
        <div className="catalog-table-panel">
          <div className="section-title-row">
            <div>
              <h2>Catalog records</h2>
              <p>
                {filtered.length} of {catalog.length} local records
              </p>
            </div>
            <span className="local-only-mark">
              <ShieldCheck size={15} /> IndexedDB
            </span>
          </div>
          <div className="candidate-table-wrap">
            <table className="data-table catalog-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Profile</th>
                  <th>Verification</th>
                  <th>Updated</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((record) => {
                  const profile = profiles.find((item) => item.id === record.profileId);
                  return (
                    <tr
                      key={record.id}
                      className={selected?.id === record.id ? "selected-row" : ""}
                      onClick={() => setSelectedId(record.id)}
                    >
                      <td>
                        <strong>{record.displayName}</strong>
                        <span className="table-subtext">{record.identityKey.replace(`${record.profileId}::`, "")}</span>
                      </td>
                      <td>
                        <span className="profile-table-label">{profile?.name ?? record.profileId}</span>
                        {record.sample && <small className="sample-tag">demo</small>}
                      </td>
                      <td>
                        <VerificationBadge verification={record.verification} />
                      </td>
                      <td>
                        <time dateTime={record.updatedAt}>{new Date(record.updatedAt).toLocaleDateString()}</time>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {filtered.length === 0 && <div className="table-empty">No catalog records match this filter.</div>}
          </div>
        </div>

        <aside className="record-inspector">
          {selected ? (
            <>
              <div className="record-inspector-heading">
                <div>
                  <span>{selected.recordType}</span>
                  <h2>{selected.displayName}</h2>
                  <p>{selected.identityKey}</p>
                </div>
                <VerificationBadge verification={selected.verification} />
              </div>
              <dl className="record-facts">
                <div>
                  <dt>Profile</dt>
                  <dd>{profiles.find((profile) => profile.id === selected.profileId)?.name ?? selected.profileId}</dd>
                </div>
                <div>
                  <dt>Fingerprint</dt>
                  <dd>
                    <code>{selected.fingerprint.slice(0, 18)}…</code>
                  </dd>
                </div>
                <div>
                  <dt>Created</dt>
                  <dd>{new Date(selected.createdAt).toLocaleString()}</dd>
                </div>
                <div>
                  <dt>Last batch</dt>
                  <dd>{selected.batchId ?? "—"}</dd>
                </div>
              </dl>
              <div className="inspector-section">
                <h4>Canonical data</h4>
                <JsonViewer value={selected.data} compact />
              </div>
              <div className="inspector-section">
                <h4>Source evidence</h4>
                {selected.evidence.length ? (
                  <JsonViewer value={selected.evidence} compact />
                ) : (
                  <p className="muted-copy">No evidence objects are attached. Treat this record as unverified.</p>
                )}
              </div>
            </>
          ) : (
            <div className="inspector-empty">Select a record to inspect it.</div>
          )}
        </aside>
      </section>
    </div>
  );
}

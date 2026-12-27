import { useState } from "react";
import { RotateCcw, ShieldCheck } from "lucide-react";
import type { ImportBatch, InfusionProfile } from "../core/types";
import { JsonViewer } from "./JsonViewer";

export function BatchHistoryView({
  batches,
  profiles,
  busy,
  onUndo,
}: {
  batches: ImportBatch[];
  profiles: InfusionProfile[];
  busy: boolean;
  onUndo: (batchId: string) => Promise<void>;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(batches[0]?.id ?? null);
  const selected = batches.find((batch) => batch.id === selectedId) ?? batches[0] ?? null;

  return (
    <div className="batch-layout">
      <section className="batch-list-panel">
        <div className="section-title-row">
          <div>
            <h2>Applied batches</h2>
            <p>Append-only audit metadata with guarded inverse operations</p>
          </div>
          <span className="local-only-mark">
            <ShieldCheck size={15} /> local audit
          </span>
        </div>
        {batches.length === 0 ? (
          <div className="table-empty large">No imports have been applied yet.</div>
        ) : (
          <div className="batch-list">
            {batches.map((batch) => {
              const profile = profiles.find((item) => item.id === batch.profileId);
              return (
                <button
                  key={batch.id}
                  type="button"
                  className={selected?.id === batch.id ? "active" : ""}
                  onClick={() => setSelectedId(batch.id)}
                >
                  <div>
                    <strong>{profile?.name ?? batch.profileId}</strong>
                    <span>{new Date(batch.appliedAt).toLocaleString()}</span>
                  </div>
                  <div className="batch-counts">
                    <span>+{batch.addedCount}</span>
                    <span>↗{batch.enrichedCount}</span>
                    {batch.undoneAt && <em>undone</em>}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <aside className="batch-inspector">
        {selected ? (
          <>
            <div className="batch-inspector-heading">
              <div>
                <span>{selected.source.kind}</span>
                <h2>{profiles.find((profile) => profile.id === selected.profileId)?.name ?? selected.profileId}</h2>
                <p>{selected.id}</p>
              </div>
              {selected.undoneAt ? (
                <span className="undone-mark">Undone</span>
              ) : (
                <button
                  className="danger-outline-button"
                  type="button"
                  disabled={busy}
                  onClick={() => void onUndo(selected.id)}
                >
                  <RotateCcw size={16} /> Undo safely
                </button>
              )}
            </div>
            <div className="batch-stat-grid">
              <div>
                <span>Added</span>
                <strong>{selected.addedCount}</strong>
              </div>
              <div>
                <span>Enriched</span>
                <strong>{selected.enrichedCount}</strong>
              </div>
              <div>
                <span>Skipped</span>
                <strong>{selected.skippedCount}</strong>
              </div>
              <div>
                <span>Operations</span>
                <strong>{selected.operations.length}</strong>
              </div>
            </div>
            <dl className="record-facts">
              <div>
                <dt>Applied</dt>
                <dd>{new Date(selected.appliedAt).toLocaleString()}</dd>
              </div>
              <div>
                <dt>Revision</dt>
                <dd>
                  r{selected.workspaceRevisionBefore} → r{selected.workspaceRevisionAfter}
                </dd>
              </div>
              <div>
                <dt>Preview digest</dt>
                <dd>
                  <code>{selected.previewDigest.slice(0, 22)}…</code>
                </dd>
              </div>
              <div>
                <dt>Source verification</dt>
                <dd>{selected.source.verification ?? "unverified"}</dd>
              </div>
              {selected.undoneAt && (
                <div>
                  <dt>Undone</dt>
                  <dd>
                    {new Date(selected.undoneAt).toLocaleString()} at r{selected.workspaceRevisionAfterUndo}
                  </dd>
                </div>
              )}
            </dl>
            <details className="json-details" open>
              <summary>Operation evidence</summary>
              <JsonViewer value={selected.operations} compact />
            </details>
            <details className="json-details">
              <summary>Source envelope</summary>
              <JsonViewer value={selected.source} compact />
            </details>
          </>
        ) : (
          <div className="inspector-empty">Select a batch to inspect it.</div>
        )}
      </aside>
    </div>
  );
}

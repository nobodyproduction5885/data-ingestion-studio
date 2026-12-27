import { useRef, type ChangeEvent } from "react";
import { Download, HardDrive, RotateCcw, ShieldX, Upload } from "lucide-react";
import { validateWorkspaceBackup } from "../core/backup";
import { assertByteLimit, MAX_WORKSPACE_BACKUP_BYTES } from "../core/limits";
import type { WorkspaceBackup, RestoreInspection } from "../storage/db";

function downloadBackup(backup: WorkspaceBackup): void {
  const timestamp = backup.exportedAt.replace(/[:.]/g, "-");
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `data-ingestion-studio-backup-v${backup.schemaVersion[0]}-${timestamp}.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function SettingsView({
  recordCount,
  batchCount,
  revision,
  busy,
  onExport,
  onInspectRestore,
  onRestore,
  onReset,
  onNotice,
  onError,
}: {
  recordCount: number;
  batchCount: number;
  revision: number;
  busy: boolean;
  onExport: () => Promise<WorkspaceBackup>;
  onInspectRestore: (backup: WorkspaceBackup) => Promise<RestoreInspection>;
  onRestore: (backup: WorkspaceBackup, expectedCurrentRevision: number, expectedReviewGuard: string) => Promise<void>;
  onReset: (seedDemo: boolean) => Promise<void>;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}) {
  const restoreInput = useRef<HTMLInputElement | null>(null);

  const exportNow = async () => {
    try {
      const backup = await onExport();
      downloadBackup(backup);
      onNotice(
        `Exported backup v${backup.schemaVersion}: ${backup.catalog.length} records, ${backup.batches.length} batches and ${backup.schemaVersion === "2.0" ? backup.reviewSessions.length : 0} saved reviews.`,
      );
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  };

  const restoreFile = async (file: File) => {
    try {
      assertByteLimit(file.size, MAX_WORKSPACE_BACKUP_BYTES, "Workspace backup");
      const parsed = JSON.parse(await file.text()) as unknown;
      const validated = await validateWorkspaceBackup(parsed);
      const inspection = await onInspectRestore(validated);
      const versions = inspection.profileVersions.slice(0, 8).join(", ") || "none";
      const more = inspection.profileVersions.length > 8 ? " (and more)" : "";
      const confirmed = window.confirm(
        `Restore preview (no changes made)\nBackup: v${validated.schemaVersion}\n` +
          `Records: ${inspection.currentRecords} → ${inspection.incomingRecords}; batches: ${inspection.currentBatches} → ${inspection.incomingBatches}\n` +
          `Saved previews/receipts/sessions incoming: ${inspection.incomingReviews}/${inspection.incomingReceipts}/${inspection.incomingSessions}\n` +
          `Overlapping identities: ${inspection.overlappingIdentities}; different fingerprints: ${inspection.conflictingIdentities}\n` +
          `Profile versions: ${versions}${more}\nRevision: ${inspection.currentRevision} → ${inspection.resultingRevision}\n` +
          (inspection.legacyV1 ? "WARNING: Legacy v1 does not preserve saved reviews or receipts.\n" : "") +
          "Replace the local workspace atomically? This cannot be undone.",
      );
      if (!confirmed) {
        onNotice("Workspace restore cancelled; no local data was changed.");
        return;
      }
      await onRestore(validated, inspection.currentRevision, inspection.reviewGuard);
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  };

  const reset = async (seedDemo: boolean) => {
    const label = seedDemo ? "replace this workspace with demonstration data" : "delete every local record and batch";
    if (!window.confirm(`This will ${label}. Continue?`)) return;
    await onReset(seedDemo);
  };

  return (
    <div className="settings-page">
      <section className="workspace-storage-card">
        <div className="storage-icon">
          <HardDrive size={26} />
        </div>
        <div>
          <span>Browser-local IndexedDB workspace</span>
          <h2>
            {recordCount} records · {batchCount} batches
          </h2>
          <p>Revision {revision}. No backend, account, telemetry, or cloud synchronization is required.</p>
        </div>
      </section>

      <div className="settings-grid">
        <section className="settings-section">
          <h2>Portable backup</h2>
          <p>
            Backup v2 preserves the catalog, batches, immutable previews, receipts, saved review selections and
            workspace revision, with integrity hashes. Older v1 files remain importable.
          </p>
          <div className="settings-actions">
            <button className="primary-button" type="button" disabled={busy} onClick={() => void exportNow()}>
              <Download size={17} /> Export workspace
            </button>
            <button
              className="secondary-button"
              type="button"
              disabled={busy}
              onClick={() => restoreInput.current?.click()}
            >
              <Upload size={17} /> Restore backup
            </button>
            <input
              ref={restoreInput}
              className="visually-hidden"
              type="file"
              accept=".json"
              onChange={(event: ChangeEvent<HTMLInputElement>) => {
                const file = event.target.files?.[0];
                if (file) void restoreFile(file);
                event.currentTarget.value = "";
              }}
            />
          </div>
          <div className="settings-note">
            Restore previews record counts, profile versions, identity overlaps and resulting revision before
            confirmation. It validates hashes and references before one atomic replacement, and refuses changes after
            inspection. Hashes detect corruption, not malicious modification.
          </div>
        </section>

        <section className="settings-section">
          <h2>Privacy boundary</h2>
          <p>Generic data ingestion is deliberately restricted to reusable, non-user-specific content.</p>
          <ul className="boundary-list">
            <li>
              <span>Allowed</span> Reference catalogs, prompts, definitions, templates, presets, ontologies, and source
              metadata.
            </li>
            <li>
              <span>Rejected</span> Credentials, tokens, private keys, personal email addresses, social-security
              numbers, and payment-card data.
            </li>
            <li>
              <span>Separate workflow</span> User histories, accounting postings, private observations, and other
              transactional records.
            </li>
          </ul>
        </section>

        <section className="settings-section danger-zone">
          <h2>
            <ShieldX size={20} /> Reset local workspace
          </h2>
          <p>Reset is destructive. Export a backup first when this workspace contains anything you care about.</p>
          <div className="settings-actions">
            <button className="danger-outline-button" type="button" disabled={busy} onClick={() => void reset(true)}>
              <RotateCcw size={17} /> Reset with demo data
            </button>
            <button className="danger-button" type="button" disabled={busy} onClick={() => void reset(false)}>
              Reset to empty
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}

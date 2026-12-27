import { AlertCircle, CheckCircle2, X } from "lucide-react";
import { AppShell } from "./components/AppShell";
import { BatchHistoryView } from "./components/BatchHistoryView";
import { CatalogView } from "./components/CatalogView";
import { ImportWorkspace } from "./components/ImportWorkspace";
import { ProfilesView } from "./components/ProfilesView";
import { SettingsView } from "./components/SettingsView";
import { useStudio } from "./state/useStudio";

export default function App() {
  const studio = useStudio();

  return (
    <AppShell
      page={studio.page}
      setPage={studio.setPage}
      revision={studio.meta?.revision ?? 0}
      recordCount={studio.catalog.length}
      batchCount={studio.batches.length}
      busy={studio.busy}
    >
      {studio.error && (
        <div className="global-message error-message">
          <AlertCircle size={18} />
          <span>{studio.error}</span>
          <button type="button" onClick={() => studio.setError(null)} aria-label="Dismiss error">
            <X size={17} />
          </button>
        </div>
      )}
      {studio.notice && (
        <div className="global-message notice-message">
          <CheckCircle2 size={18} />
          <span>{studio.notice}</span>
          <button type="button" onClick={() => studio.setNotice(null)} aria-label="Dismiss notice">
            <X size={17} />
          </button>
        </div>
      )}

      {studio.page === "import" && (
        <ImportWorkspace
          profile={studio.profile}
          profiles={studio.profiles}
          catalog={studio.catalog}
          preview={studio.preview}
          reviewSession={studio.reviewSession}
          savedReviews={studio.savedReviews}
          busy={studio.busy}
          onProfileChange={studio.chooseProfile}
          onPreview={studio.createPreview}
          onToggleDecision={studio.toggleDecision}
          onToggleAll={studio.toggleAllApplicable}
          onApply={studio.commitPreview}
          onResume={studio.resumeReview}
          onDiscard={studio.discardReview}
          onHandoff={studio.reviewedHandoff}
          onNotice={(message) => studio.setNotice(message)}
          onError={(message) => studio.setError(message)}
        />
      )}
      {studio.page === "catalog" && <CatalogView catalog={studio.catalog} profiles={studio.profiles} />}
      {studio.page === "profiles" && (
        <ProfilesView
          profiles={studio.profiles}
          catalog={studio.catalog}
          onNotice={(message) => studio.setNotice(message)}
        />
      )}
      {studio.page === "batches" && (
        <BatchHistoryView batches={studio.batches} profiles={studio.profiles} busy={studio.busy} onUndo={studio.undo} />
      )}
      {studio.page === "settings" && (
        <SettingsView
          recordCount={studio.catalog.length}
          batchCount={studio.batches.length}
          revision={studio.meta?.revision ?? 0}
          busy={studio.busy}
          onExport={studio.exportBackup}
          onInspectRestore={studio.inspectRestore}
          onRestore={studio.restoreBackup}
          onReset={studio.reset}
          onNotice={(message) => studio.setNotice(message)}
          onError={(message) => studio.setError(message)}
        />
      )}
    </AppShell>
  );
}

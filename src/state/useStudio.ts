import { useCallback, useEffect, useMemo, useState } from "react";
import { parseInput, type InputFormat } from "../core/parser";
import { buildPreview } from "../core/preview";
import { ReviewContractError } from "../core/review-contract";
import { ReviewSessionError, type ReviewSession } from "../core/review-session";
import { BUILTIN_PROFILES, getProfile } from "../core/profiles";
import type { CatalogRecord, ImportBatch, PreviewResult, WorkspaceMeta } from "../core/types";
import {
  applyReviewSession,
  createReviewSession,
  discardReviewSession,
  exportReviewedHandoff,
  inspectSavedReviews,
  resumeReviewSession,
  updateReviewSelection,
  type SavedReview,
  persistPreview,
  exportWorkspace,
  getWorkspaceMeta,
  initializeWorkspace,
  inspectWorkspaceRestore,
  type RestoreInspection,
  listBatches,
  listCatalog,
  resetWorkspace,
  restoreWorkspace,
  undoBatch,
  type WorkspaceBackup,
} from "../storage/db";

export type StudioPage = "import" | "catalog" | "profiles" | "batches" | "settings";

function applyFailureInvalidatesPreview(error: unknown, message: string): boolean {
  if (error instanceof ReviewContractError) {
    return error.code.startsWith("persisted_preview_") || error.code === "applied_preview_selection_mismatch";
  }
  return /preview is stale|target no longer matches|now exists|no longer exists|changed after preview|changed after preflight/i.test(
    message,
  );
}

export function useStudio() {
  const [page, setPage] = useState<StudioPage>("import");
  const [profileId, setProfileId] = useState(BUILTIN_PROFILES[0].id);
  const [catalog, setCatalog] = useState<CatalogRecord[]>([]);
  const [batches, setBatches] = useState<ImportBatch[]>([]);
  const [meta, setMeta] = useState<WorkspaceMeta | null>(null);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [reviewSession, setReviewSession] = useState<ReviewSession | null>(null);
  const [savedReviews, setSavedReviews] = useState<SavedReview[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const profile = useMemo(() => getProfile(profileId), [profileId]);

  const refresh = useCallback(async () => {
    const [nextMeta, nextCatalog, nextBatches, reviews] = await Promise.all([
      getWorkspaceMeta(),
      listCatalog(),
      listBatches(),
      inspectSavedReviews(),
    ]);
    setMeta(nextMeta);
    setCatalog(nextCatalog);
    setBatches(nextBatches);
    setSavedReviews(reviews);
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        await initializeWorkspace();
        if (active) await refresh();
      } catch (caught) {
        if (active) setError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        if (active) setBusy(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [refresh]);

  const createPreview = useCallback(
    async (input: string, format: InputFormat) => {
      setBusy(true);
      setError(null);
      setNotice(null);
      setPreview(null);
      setReviewSession(null);
      try {
        if (!meta) throw new Error("Workspace is not initialized.");
        const parsed = parseInput(input, profile, format);
        const result = await buildPreview(parsed.pack, profile, catalog, meta.revision);
        await persistPreview(result);
        await createReviewSession(result.digest);
        const resumed = await resumeReviewSession(result.digest);
        setPreview(resumed.preview);
        setReviewSession(resumed.session);
        setSavedReviews(await inspectSavedReviews());
        if (parsed.warnings.length > 0) setNotice(parsed.warnings.join(" "));
        return resumed.preview;
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : String(caught);
        setError(message);
        if (caught instanceof ReviewContractError) await refresh();
        throw caught;
      } finally {
        setBusy(false);
      }
    },
    [catalog, meta, profile, refresh],
  );

  const saveSelection = useCallback(
    async (ids: string[]) => {
      if (!reviewSession) return;
      setBusy(true);
      setError(null);
      try {
        await updateReviewSelection(reviewSession.previewDigest, ids, reviewSession.sessionRevision);
        const resumed = await resumeReviewSession(reviewSession.previewDigest);
        setPreview(resumed.preview);
        setReviewSession(resumed.session);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught));
        setPreview(null);
        setReviewSession(null);
      } finally {
        try {
          setSavedReviews(await inspectSavedReviews());
        } catch (caught) {
          setError(caught instanceof Error ? caught.message : String(caught));
        }
        setBusy(false);
      }
    },
    [reviewSession],
  );

  const toggleDecision = useCallback(
    async (candidateId: string, selected: boolean) => {
      if (!reviewSession) return;
      const ids = reviewSession.selectedCandidateIds.filter((id) => id !== candidateId);
      if (selected) ids.push(candidateId);
      await saveSelection(ids);
    },
    [reviewSession, saveSelection],
  );

  const toggleAllApplicable = useCallback(
    async (selected: boolean) => {
      if (!preview) return;
      await saveSelection(
        selected
          ? preview.decisions
              .filter((decision) => decision.status === "new" || decision.status === "enrich_existing")
              .map((decision) => decision.candidateId)
          : [],
      );
    },
    [preview, saveSelection],
  );

  const resumeReview = useCallback(async (digest: string) => {
    setBusy(true);
    setError(null);
    setPreview(null);
    setReviewSession(null);
    try {
      const resumed = await resumeReviewSession(digest);
      setProfileId(resumed.session.profileId);
      setPreview(resumed.preview);
      setReviewSession(resumed.session);
      setSavedReviews(await inspectSavedReviews());
      setNotice("Resumed saved selection. Target application must revalidate exported intent before mutation.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  }, []);

  const discardReview = useCallback(
    async (digest: string) => {
      setBusy(true);
      setError(null);
      try {
        await discardReviewSession(digest);
        if (reviewSession?.previewDigest === digest) {
          setPreview(null);
          setReviewSession(null);
        }
        setSavedReviews(await inspectSavedReviews());
        setNotice("Discarded the saved session. Immutable preview and catalog evidence retained.");
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        setBusy(false);
      }
    },
    [reviewSession],
  );

  const reviewedHandoff = useCallback(async () => {
    if (!reviewSession) return null;
    setBusy(true);
    setError(null);
    try {
      return await exportReviewedHandoff(reviewSession.previewDigest, reviewSession.sessionRevision);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      setPreview(null);
      setReviewSession(null);
      setSavedReviews(await inspectSavedReviews());
      return null;
    } finally {
      setBusy(false);
    }
  }, [reviewSession]);

  const commitPreview = useCallback(async () => {
    if (!reviewSession) return;
    setBusy(true);
    setError(null);
    try {
      const { batch } = await applyReviewSession(reviewSession.previewDigest, reviewSession.sessionRevision);
      setNotice(
        `Applied ${batch.addedCount} new and ${batch.enrichedCount} enriched record${batch.addedCount + batch.enrichedCount === 1 ? "" : "s"}.`,
      );
      setPreview(null);
      setReviewSession(null);
      await refresh();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      setError(message);
      if (caught instanceof ReviewSessionError || applyFailureInvalidatesPreview(caught, message)) {
        setPreview(null);
        setReviewSession(null);
        try {
          await refresh();
        } catch (refreshError) {
          setError(
            `${message} Workspace refresh also failed: ${refreshError instanceof Error ? refreshError.message : String(refreshError)}`,
          );
        }
      }
    } finally {
      setBusy(false);
    }
  }, [reviewSession, refresh]);

  const undo = useCallback(
    async (batchId: string) => {
      setBusy(true);
      setError(null);
      try {
        const batch = await undoBatch(batchId);
        setNotice(`Batch ${batch.id.slice(0, 18)}… was safely undone.`);
        await refresh();
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  const reset = useCallback(
    async (seedDemo: boolean) => {
      setBusy(true);
      setError(null);
      try {
        await resetWorkspace(seedDemo);
        setPreview(null);
        setReviewSession(null);
        setNotice(seedDemo ? "Workspace reset with demonstration records." : "Workspace reset to an empty catalog.");
        await refresh();
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  const exportBackup = useCallback(async () => exportWorkspace(), []);
  const inspectRestore = useCallback(
    async (backup: WorkspaceBackup): Promise<RestoreInspection> => inspectWorkspaceRestore(backup),
    [],
  );

  const restoreBackup = useCallback(
    async (backup: WorkspaceBackup, expectedCurrentRevision: number, expectedReviewGuard: string) => {
      setBusy(true);
      setError(null);
      try {
        await restoreWorkspace(backup, expectedCurrentRevision, expectedReviewGuard);
        setPreview(null);
        setReviewSession(null);
        setNotice(`Restored ${backup.catalog.length} catalog records from backup.`);
        await refresh();
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  const chooseProfile = useCallback((nextProfileId: string) => {
    setProfileId(nextProfileId);
    setPreview(null);
    setReviewSession(null);
  }, []);

  return {
    page,
    setPage,
    profile,
    profileId,
    chooseProfile,
    profiles: BUILTIN_PROFILES,
    catalog,
    batches,
    meta,
    preview,
    reviewSession,
    savedReviews,
    setPreview,
    busy,
    error,
    notice,
    setError,
    setNotice,
    createPreview,
    toggleDecision,
    toggleAllApplicable,
    commitPreview,
    resumeReview,
    discardReview,
    reviewedHandoff,
    undo,
    reset,
    exportBackup,
    inspectRestore,
    restoreBackup,
    refresh,
  };
}

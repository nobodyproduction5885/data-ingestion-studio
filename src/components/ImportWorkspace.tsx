import { useMemo, useRef, useState, type ChangeEvent, type MouseEvent } from "react";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  ClipboardCopy,
  FileJson,
  FileUp,
  Filter,
  Play,
  Search,
  ShieldCheck,
  Sparkles,
  XCircle,
} from "lucide-react";
import { assertByteLimit, MAX_INFUSION_INPUT_BYTES } from "../core/limits";
import type { InputFormat } from "../core/parser";
import { buildLlmRequest } from "../core/prompt";
import { buildGenerationBrief } from "../core/generation-brief";
import type { ReviewSession } from "../core/review-session";
import type { ReviewedHandoff } from "../core/reviewed-handoff";
import type { SavedReview } from "../storage/db";
import type { CatalogRecord, CandidateDecision, InfusionProfile, PreviewResult } from "../core/types";
import { samplePackFor } from "../data/samples";
import { JsonViewer } from "./JsonViewer";
import { StatusBadge, TrustBadge } from "./StatusBadge";

interface ImportWorkspaceProps {
  profile: InfusionProfile;
  profiles: InfusionProfile[];
  catalog: CatalogRecord[];
  preview: PreviewResult | null;
  reviewSession: ReviewSession | null;
  savedReviews: SavedReview[];
  busy: boolean;
  onProfileChange: (profileId: string) => void;
  onPreview: (input: string, format: InputFormat) => Promise<PreviewResult>;
  onToggleDecision: (candidateId: string, selected: boolean) => Promise<void>;
  onToggleAll: (selected: boolean) => Promise<void>;
  onApply: () => Promise<void>;
  onResume: (digest: string) => Promise<void>;
  onDiscard: (digest: string) => Promise<void>;
  onHandoff: () => Promise<ReviewedHandoff | null>;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}

function downloadJson(value: unknown, filename: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2) + "\n"], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const summaryItems: Array<{ key: keyof PreviewResult["summary"]; label: string; tone: string }> = [
  { key: "new", label: "New", tone: "good" },
  { key: "enrichExisting", label: "Enrich", tone: "info" },
  { key: "exactDuplicates", label: "Exact dupes", tone: "muted" },
  { key: "probableDuplicates", label: "Review dupes", tone: "warn" },
  { key: "conflicts", label: "Conflicts", tone: "danger" },
  { key: "invalid", label: "Invalid", tone: "danger" },
  { key: "lowValue", label: "Low value", tone: "purple" },
];

function scoreLabel(score: number): string {
  if (score >= 80) return "Strong";
  if (score >= 60) return "Useful";
  if (score >= 45) return "Thin";
  return "Weak";
}

function decisionMatches(decision: CandidateDecision, query: string, status: string): boolean {
  const queryMatch =
    !query || `${decision.displayName} ${decision.identityKey}`.toLocaleLowerCase().includes(query.toLocaleLowerCase());
  const statusMatch = status === "all" || decision.status === status;
  return queryMatch && statusMatch;
}

export function ImportWorkspace({
  profile,
  profiles,
  catalog,
  preview,
  reviewSession,
  savedReviews,
  busy,
  onProfileChange,
  onPreview,
  onToggleDecision,
  onToggleAll,
  onApply,
  onResume,
  onDiscard,
  onHandoff,
  onNotice,
  onError,
}: ImportWorkspaceProps) {
  const [input, setInput] = useState("");
  const [format, setFormat] = useState<InputFormat>("auto");
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const [artifactBusy, setArtifactBusy] = useState(false);

  const filtered = useMemo(
    () => preview?.decisions.filter((decision) => decisionMatches(decision, query, statusFilter)) ?? [],
    [preview, query, statusFilter],
  );
  const selectedDecision =
    preview?.decisions.find((decision) => decision.candidateId === selectedCandidateId) ??
    preview?.decisions[0] ??
    null;
  const applicableCount =
    preview?.decisions.filter((decision) => decision.status === "new" || decision.status === "enrich_existing")
      .length ?? 0;
  const allApplicableSelected =
    applicableCount > 0 &&
    preview?.decisions
      .filter((decision) => decision.status === "new" || decision.status === "enrich_existing")
      .every((decision) => decision.selected);

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(buildLlmRequest(profile, catalog));
      onNotice(`Copied the ${profile.name} prompt text.`);
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  };

  const generationBrief = async (copy: boolean) => {
    setArtifactBusy(true);
    try {
      const brief = await buildGenerationBrief(profile, catalog);
      if (copy) await navigator.clipboard.writeText(JSON.stringify(brief, null, 2));
      else downloadJson(brief, `infusion-generation-${brief.target.profile}.json`);
      onNotice(
        `${copy ? "Copied" : "Downloaded"} generation brief with ${brief.existingStudioIdentityKeys.length} local identities · ${brief.generationBriefDigest.slice(0, 12)}…`,
      );
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      setArtifactBusy(false);
    }
  };

  const handoff = async (copy: boolean) => {
    try {
      const result = await onHandoff();
      if (!result) return;
      if (copy) await navigator.clipboard.writeText(JSON.stringify(result, null, 2));
      else downloadJson(result, `infusion-reviewed-${result.target.profile}-${result.handoffDigest.slice(0, 12)}.json`);
      onNotice(
        `${copy ? "Copied" : "Exported"} reviewed handoff · ${result.handoffDigest.slice(0, 12)}… Target must revalidate and authorize mutation.`,
      );
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  };

  const loadSample = () => {
    setInput(samplePackFor(profile));
    setFormat("json");
    setSelectedCandidateId(null);
    onNotice(`Loaded a demonstration ${profile.name} pack.`);
  };

  const previewInput = async () => {
    try {
      const result = await onPreview(input, format);
      setSelectedCandidateId(result.decisions[0]?.candidateId ?? null);
    } catch {
      // The owning state hook has already surfaced the actionable error.
    }
  };

  const openFile = async (file: File) => {
    try {
      assertByteLimit(file.size, MAX_INFUSION_INPUT_BYTES, "Input file");
      const text = await file.text();
      setInput(text);
      setFormat("auto");
      setSelectedCandidateId(null);
      onNotice(`Loaded ${file.name} (${Math.round(file.size / 1024)} KB).`);
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <div className="import-page">
      <section className="import-control-band">
        <div className="profile-picker-block">
          <label htmlFor="profile-select">Target profile</label>
          <div className="profile-select-row">
            <select
              id="profile-select"
              value={profile.id}
              disabled={busy}
              onChange={(event: ChangeEvent<HTMLSelectElement>) => onProfileChange(event.target.value)}
            >
              {profiles.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
            <TrustBadge tier={profile.trustTier} />
          </div>
          <p>{profile.description}</p>
        </div>
        <div className="import-actions">
          <button
            className="secondary-button"
            type="button"
            disabled={busy || artifactBusy}
            onClick={() => void generationBrief(true)}
          >
            <ClipboardCopy size={17} /> Copy generation brief
          </button>
          <button
            className="secondary-button"
            type="button"
            disabled={busy || artifactBusy}
            onClick={() => void generationBrief(false)}
          >
            <FileJson size={17} /> Download generation brief
          </button>
          <button className="secondary-button" type="button" onClick={copyPrompt}>
            <ClipboardCopy size={17} /> Copy prompt text
          </button>
          <button className="secondary-button" type="button" onClick={loadSample}>
            <Sparkles size={17} /> Load demo pack
          </button>
          <button className="icon-label-button" type="button" onClick={() => fileInput.current?.click()}>
            <FileUp size={17} /> Upload
          </button>
          <input
            ref={fileInput}
            className="visually-hidden"
            type="file"
            accept=".json,.jsonl,.yaml,.yml,.csv,.md,.txt"
            onChange={(event: ChangeEvent<HTMLInputElement>) => {
              const file = event.target.files?.[0];
              if (file) void openFile(file);
              event.currentTarget.value = "";
            }}
          />
        </div>
      </section>

      {savedReviews.length > 0 && (
        <section className="saved-reviews" aria-label="Saved reviews">
          <h2>Saved reviews</h2>
          <p>Resume a saved selection or discard only its session.</p>
          {savedReviews
            .filter((review) => review.session?.state !== "applied")
            .map((review) => (
              <div className="saved-review" key={review.previewDigest}>
                <div>
                  <strong>
                    {review.session
                      ? (profiles.find((item) => item.id === review.session!.profileId)?.name ??
                        review.session.profileId)
                      : "Unavailable review"}
                  </strong>
                  <span>
                    {review.previewDigest.slice(0, 12)}…{" "}
                    {reviewSession?.previewDigest === review.previewDigest ? "· Current review" : ""}
                  </span>
                  {review.session ? (
                    <span>
                      {review.session.selectedCandidateIds.length}/{review.total} selected · {review.sourceName} ·{" "}
                      {review.session.updatedAt}
                    </span>
                  ) : (
                    <span role="alert">{review.error}</span>
                  )}
                </div>
                <div className="saved-review-actions">
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={busy || Boolean(review.error)}
                    onClick={() => void onResume(review.previewDigest)}
                  >
                    Resume review
                  </button>
                  <button
                    type="button"
                    className="icon-label-button"
                    disabled={busy}
                    onClick={() => void onDiscard(review.previewDigest)}
                  >
                    Discard session
                  </button>
                </div>
              </div>
            ))}
          {savedReviews.some((review) => review.session?.state === "applied") && (
            <details>
              <summary>Applied locally · saved sessions</summary>
              {savedReviews
                .filter((review) => review.session?.state === "applied")
                .map((review) => (
                  <div className="saved-review" key={review.previewDigest}>
                    <div>
                      <strong>
                        {profiles.find((item) => item.id === review.session!.profileId)?.name ??
                          review.session!.profileId}
                      </strong>
                      <span>
                        {review.previewDigest.slice(0, 12)}… · Applied locally · {review.session!.updatedAt}
                      </span>
                    </div>
                    <button
                      className="icon-label-button"
                      type="button"
                      disabled={busy}
                      onClick={() => void onDiscard(review.previewDigest)}
                    >
                      Discard applied session
                    </button>
                  </div>
                ))}
            </details>
          )}
        </section>
      )}

      <section className="source-editor-panel">
        <div className="panel-heading-row">
          <div>
            <h2>Candidate payload</h2>
            <p>
              Paste JSON, JSONL, YAML, CSV, or a Markdown table. Previews are saved locally; your catalog stays
              unchanged.
            </p>
          </div>
          <label className="format-select">
            <span>Format</span>
            <select
              value={format}
              onChange={(event: ChangeEvent<HTMLSelectElement>) => setFormat(event.target.value as InputFormat)}
            >
              <option value="auto">Auto detect</option>
              <option value="json">JSON</option>
              <option value="jsonl">JSONL</option>
              <option value="yaml">YAML</option>
              <option value="csv">CSV</option>
              <option value="markdown">Markdown table</option>
            </select>
          </label>
        </div>
        <textarea
          aria-label="Candidate payload"
          value={input}
          onChange={(event: ChangeEvent<HTMLTextAreaElement>) => setInput(event.target.value)}
          placeholder={"Paste an nw.infusion-pack.v1 payload or a raw record array here…"}
          spellCheck={false}
        />
        <div className="editor-footer">
          <div className="boundary-note">
            <ShieldCheck size={16} /> Credentials and personal data are rejected before apply.
          </div>
          <button
            className="primary-button"
            type="button"
            disabled={busy || !input.trim()}
            onClick={() => void previewInput()}
          >
            <Play size={17} fill="currentColor" /> {busy ? "Analyzing…" : "Build preview"}
          </button>
        </div>
      </section>

      {!preview && (
        <section className="empty-preview">
          <FileJson size={38} strokeWidth={1.5} />
          <h2>No preview yet</h2>
          <p>
            The engine will normalize every record, resolve identities, detect duplicates, score usefulness, and expose
            conflicts without changing the catalog.
          </p>
          <div className="empty-preview-steps">
            <span>
              <strong>1</strong> Generate or paste
            </span>
            <ChevronRight size={15} />
            <span>
              <strong>2</strong> Preview decisions
            </span>
            <ChevronRight size={15} />
            <span>
              <strong>3</strong> Export reviewed handoff
            </span>
          </div>
        </section>
      )}

      {preview && (
        <section className="preview-workspace">
          <div className="preview-summary-grid">
            <div className="summary-total">
              <span>Parsed records</span>
              <strong>{preview.summary.total}</strong>
              <small>
                Digest {preview.digest.slice(0, 10)}… · workspace r{preview.workspaceRevision}
                {reviewSession && <> · session r{reviewSession.sessionRevision}</>}
              </small>
            </div>
            {summaryItems.map((item) => (
              <button
                key={item.key}
                className={`summary-metric tone-${item.tone}`}
                type="button"
                onClick={() =>
                  setStatusFilter(
                    (
                      {
                        enrichExisting: "enrich_existing",
                        exactDuplicates: "exact_duplicate",
                        probableDuplicates: "probable_duplicate",
                        conflicts: "conflict",
                        lowValue: "low_value",
                      } as Record<string, string>
                    )[item.key] ?? String(item.key),
                  )
                }
              >
                <span>{item.label}</span>
                <strong>{preview.summary[item.key]}</strong>
              </button>
            ))}
          </div>

          <div className="preview-toolbar">
            <div className="search-control">
              <Search size={16} />
              <input
                value={query}
                onChange={(event: ChangeEvent<HTMLInputElement>) => setQuery(event.target.value)}
                placeholder="Search candidates"
              />
            </div>
            <label className="filter-control">
              <Filter size={16} />
              <select
                value={statusFilter}
                onChange={(event: ChangeEvent<HTMLSelectElement>) => setStatusFilter(event.target.value)}
              >
                <option value="all">All decisions</option>
                <option value="new">New</option>
                <option value="enrich_existing">Enrichment</option>
                <option value="exact_duplicate">Exact duplicate</option>
                <option value="probable_duplicate">Probable duplicate</option>
                <option value="conflict">Conflict</option>
                <option value="invalid">Invalid</option>
                <option value="low_value">Low value</option>
                <option value="unsupported">Unsupported</option>
              </select>
            </label>
            <label className="select-all-control">
              <input
                type="checkbox"
                disabled={busy}
                checked={Boolean(allApplicableSelected)}
                onChange={(event: ChangeEvent<HTMLInputElement>) => void onToggleAll(event.target.checked)}
              />
              Select applicable
            </label>
            <span className="result-count">{filtered.length} shown</span>
          </div>

          <div className="candidate-review-layout">
            <div className="candidate-table-wrap">
              <table className="data-table candidate-table">
                <thead>
                  <tr>
                    <th aria-label="Select" />
                    <th>Decision</th>
                    <th>Candidate</th>
                    <th>Usefulness</th>
                    <th>Issues</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((decision) => {
                    const applicable = decision.status === "new" || decision.status === "enrich_existing";
                    return (
                      <tr
                        key={decision.candidateId}
                        className={selectedDecision?.candidateId === decision.candidateId ? "selected-row" : ""}
                        onClick={() => setSelectedCandidateId(decision.candidateId)}
                      >
                        <td onClick={(event: MouseEvent<HTMLTableCellElement>) => event.stopPropagation()}>
                          <input
                            type="checkbox"
                            aria-label={`Select ${decision.displayName}`}
                            disabled={busy || !applicable}
                            checked={decision.selected}
                            onChange={(event: ChangeEvent<HTMLInputElement>) =>
                              void onToggleDecision(decision.candidateId, event.target.checked)
                            }
                          />
                        </td>
                        <td>
                          <StatusBadge status={decision.status} />
                        </td>
                        <td>
                          <strong>{decision.displayName}</strong>
                          <span className="table-subtext">{decision.identityKey.replace(`${profile.id}::`, "")}</span>
                        </td>
                        <td>
                          <div className="score-cell">
                            <strong>{decision.usefulness.total}</strong>
                            <span>{scoreLabel(decision.usefulness.total)}</span>
                          </div>
                        </td>
                        <td>
                          {decision.issues.length === 0 ? (
                            <span className="issue-none">
                              <Check size={15} /> Clean
                            </span>
                          ) : (
                            <span
                              className={
                                decision.issues.some((issue) => issue.severity === "error")
                                  ? "issue-error"
                                  : "issue-warning"
                              }
                            >
                              {decision.issues.some((issue) => issue.severity === "error") ? (
                                <XCircle size={15} />
                              ) : (
                                <AlertTriangle size={15} />
                              )}{" "}
                              {decision.issues.length}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {filtered.length === 0 && <div className="table-empty">No candidates match this filter.</div>}
            </div>

            <aside className="candidate-inspector">
              {selectedDecision ? (
                <>
                  <div className="inspector-heading">
                    <div>
                      <StatusBadge status={selectedDecision.status} />
                      <h3>{selectedDecision.displayName}</h3>
                      <p>{selectedDecision.identityKey}</p>
                    </div>
                    <div className="large-score">
                      <strong>{selectedDecision.usefulness.total}</strong>
                      <span>usefulness</span>
                    </div>
                  </div>

                  <div className="score-breakdown">
                    {Object.entries(selectedDecision.usefulness)
                      .filter(([key]) => key !== "total")
                      .map(([key, value]) => (
                        <div key={key}>
                          <span>{key}</span>
                          <div>
                            <i
                              style={{
                                width: `${Math.min(100, Number(value) * (key === "completeness" || key === "novelty" ? 3.33 : key === "specificity" ? 5 : key === "provenance" ? 6.67 : 20))}%`,
                              }}
                            />
                          </div>
                          <strong>{value}</strong>
                        </div>
                      ))}
                  </div>

                  {selectedDecision.issues.length > 0 && (
                    <div className="inspector-section">
                      <h4>Validation findings</h4>
                      <ul className="issue-list">
                        {selectedDecision.issues.map((issue, index) => (
                          <li key={`${issue.code}-${index}`} className={`severity-${issue.severity}`}>
                            <strong>{issue.code.replace(/_/g, " ")}</strong>
                            <span>{issue.message}</span>
                            {issue.path && <code>{issue.path}</code>}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div className="inspector-section">
                    <h4>Field comparison</h4>
                    <div className="diff-list">
                      {selectedDecision.diffs
                        .filter((diff) => diff.kind !== "candidate_omits")
                        .map((diff) => (
                          <div key={diff.field} className={`diff-row diff-${diff.kind}`}>
                            <span>{diff.field}</span>
                            <strong>{diff.kind === "add" ? "+ add" : diff.kind}</strong>
                          </div>
                        ))}
                    </div>
                  </div>

                  <details className="json-details">
                    <summary>Normalized record JSON</summary>
                    <JsonViewer value={selectedDecision.normalizedData} compact />
                  </details>
                  {selectedDecision.evidence.length > 0 && (
                    <details className="json-details">
                      <summary>Evidence ({selectedDecision.evidence.length})</summary>
                      <JsonViewer value={selectedDecision.evidence} compact />
                    </details>
                  )}
                </>
              ) : (
                <div className="inspector-empty">Select a candidate to inspect it.</div>
              )}
            </aside>
          </div>

          <div className="apply-bar handoff-bar">
            <div>
              <strong>{preview.summary.selected} selected</strong>
              <span>
                Export portable reviewed intent. The target application must revalidate and authorize mutation.
              </span>
            </div>
            <div className="handoff-actions">
              <button
                className="primary-button"
                type="button"
                disabled={busy || preview.summary.selected === 0}
                onClick={() => void handoff(false)}
              >
                Export reviewed handoff
              </button>
              <button
                className="secondary-button"
                type="button"
                disabled={busy || preview.summary.selected === 0}
                onClick={() => void handoff(true)}
              >
                Copy reviewed handoff
              </button>
            </div>
          </div>
          <div className="apply-bar local-apply-bar">
            <div>
              <strong>Apply locally</strong>
              <span>Changes only Studio IndexedDB. Does not update the target application.</span>
            </div>
            <button
              className="secondary-button"
              type="button"
              disabled={busy || preview.summary.selected === 0}
              onClick={() => void onApply()}
            >
              <Check size={18} /> Apply to Studio catalog
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

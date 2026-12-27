import type { DecisionStatus, TrustTier, VerificationLevel } from "../core/types";

const statusLabels: Record<DecisionStatus, string> = {
  new: "New",
  enrich_existing: "Enrichment",
  exact_duplicate: "Exact duplicate",
  probable_duplicate: "Probable duplicate",
  conflict: "Conflict",
  invalid: "Invalid",
  low_value: "Low value",
  unsupported: "Unsupported",
};

export function StatusBadge({ status }: { status: DecisionStatus }) {
  return <span className={`status-badge status-${status}`}>{statusLabels[status]}</span>;
}

export function TrustBadge({ tier }: { tier: TrustTier }) {
  return <span className={`trust-badge trust-${tier}`}>{tier}</span>;
}

export function VerificationBadge({ verification }: { verification: VerificationLevel }) {
  return <span className={`verification-badge verification-${verification}`}>{verification}</span>;
}

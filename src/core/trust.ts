import type { VerificationLevel } from "./types";

export interface CandidateVerificationContext {
  current?: VerificationLevel;
  sourceClaim?: VerificationLevel;
}

/**
 * Infusion Pack source metadata is untrusted candidate metadata. A pack may
 * describe its source as reviewed, source-backed, or official, but the generic
 * importer cannot convert that claim into target-owned catalog authority.
 *
 * New imported records therefore begin unverified. Enrichment preserves the
 * target record's existing verification level. A separate target-owned review
 * action or adapter contract must perform any future promotion.
 */
export function catalogVerificationAfterCandidateImport({
  current,
}: CandidateVerificationContext = {}): VerificationLevel {
  return current ?? "unverified";
}

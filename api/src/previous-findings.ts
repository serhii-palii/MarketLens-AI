// FILE: api/src/previous-findings.ts
// How earlier findings and their human review are presented to the analysis model.
import type { RecentFinding } from "./analysis-store";

const MAX_NOTE_LENGTH = 200;

// Added to the system prompt so the model reads review states the way the owner means them.
export const REVIEW_STATE_GUIDANCE =
  "get_previous_findings results carry the owner's review_state: approved means confirmed; rejected means judged wrong or not useful (review_note may say why); pending and needs_review are unconfirmed. Do not repeat a rejected claim unless this change gives new evidence, and never treat unconfirmed findings as fact.";

function shortNote(note: string): string {
  const text = note.replace(/\s+/g, " ").trim();
  return text.length > MAX_NOTE_LENGTH
    ? `${text.slice(0, MAX_NOTE_LENGTH - 1)}…`
    : text;
}

// The result of the get_previous_findings tool. The note is the owner's own text and, like every tool result, is
// placed inside the untrusted-data markers by the caller.
export function formatPreviousFindings(findings: RecentFinding[]) {
  return {
    findings: findings.map((item) => ({
      title: item.title,
      category: item.category,
      priority: item.priority,
      confidence: item.confidence,
      review_state: item.reviewState,
      ...(item.reviewNote ? { review_note: shortNote(item.reviewNote) } : {}),
      analyzed_at: item.createdAt,
    })),
  };
}

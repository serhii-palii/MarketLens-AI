// FILE: api/src/review-store.ts
// Data access for human review: append-only review actions, the current state of each analysis, and the review queue.
import { FINDING_CATEGORIES, REVIEW_STATES, type ReviewState } from "./schemas";

export interface ReviewAction {
  id: number;
  analysisId: number;
  state: ReviewState;
  note: string;
  createdAt: string;
}

export type RecordReviewResult =
  | { status: "recorded"; action: ReviewAction }
  | { status: "not_found" }
  | { status: "not_reviewable"; analysisStatus: string }
  | { status: "unchanged"; state: ReviewState };

export interface ReviewHistory {
  currentState: ReviewState;
  actions: ReviewAction[];
}

export type FindingCategory = (typeof FINDING_CATEGORIES)[number];

export interface ReviewQueueFilter {
  state?: ReviewState | undefined;
  priority?: "low" | "medium" | "high" | undefined;
  category?: FindingCategory | undefined;
  competitorId?: number | undefined;
  pageId?: number | undefined;
  // Findings the model judged not significant are stored but hidden unless requested.
  includeMinor?: boolean | undefined;
  // Older analyses of a change that was analyzed again are hidden unless a human already reviewed them.
  includeSuperseded?: boolean | undefined;
  limit?: number | undefined;
  // Keyset paging: only analyses with an id below this value.
  before?: number | undefined;
}

export interface ReviewQueueItem {
  analysisId: number;
  changeId: number;
  pageId: number;
  pageUrl: string;
  pageLabel: string;
  competitorId: number;
  competitorName: string;
  title: string | null;
  category: string | null;
  priority: string | null;
  confidence: number | null;
  significant: boolean;
  superseded: boolean;
  reviewState: ReviewState;
  reviewNote: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

export interface ReviewQueuePage {
  items: ReviewQueueItem[];
  nextCursor: number | null;
}

export type ReviewCounts = Record<ReviewState, number>;

export const DEFAULT_QUEUE_LIMIT = 25;
export const MAX_QUEUE_LIMIT = 100;

interface ActionRow {
  id: number;
  analysis_id: number;
  state: string;
  note: string;
  created_at: string;
}

function toReviewState(value: string): ReviewState {
  const state = REVIEW_STATES.find((candidate) => candidate === value);
  if (state === undefined) throw new Error(`Unknown review state: ${value}`);
  return state;
}

function toAction(row: ActionRow): ReviewAction {
  return {
    id: row.id,
    analysisId: row.analysis_id,
    state: toReviewState(row.state),
    note: row.note,
    createdAt: row.created_at,
  };
}

// The newest review action of each analysis is its current state; an analysis without actions is pending.
const LATEST_REVIEW_JOIN =
  "LEFT JOIN review_actions r ON r.id = (SELECT MAX(id) FROM review_actions WHERE analysis_id = a.id)";
const REVIEW_FROM =
  "FROM ai_analyses a JOIN changes c ON c.id = a.change_id " +
  "JOIN monitored_pages p ON p.id = c.monitored_page_id " +
  "JOIN competitors k ON k.id = p.competitor_id " +
  LATEST_REVIEW_JOIN;
// The stored output keeps the model's finding under "finding" (next to "provenance"). A finding without the flag
// counts as significant, so an unexpected output shape never hides findings.
const SIGNIFICANT =
  "COALESCE(json_extract(a.output_json, '$.finding.significant'), 1) = 1";
const SUPERSEDED =
  "EXISTS (SELECT 1 FROM ai_analyses n WHERE n.change_id = a.change_id AND n.status = 'succeeded' AND n.id > a.id)";

function queueConditions(
  filter: ReviewQueueFilter,
  includeState: boolean,
): { where: string; binds: (string | number)[] } {
  const conditions = ["a.status = 'succeeded'"];
  const binds: (string | number)[] = [];
  if (!filter.includeMinor) conditions.push(SIGNIFICANT);
  if (!filter.includeSuperseded)
    conditions.push(`(NOT ${SUPERSEDED} OR r.id IS NOT NULL)`);
  if (includeState && filter.state !== undefined) {
    conditions.push("COALESCE(r.state, 'pending') = ?");
    binds.push(filter.state);
  }
  if (filter.priority !== undefined) {
    conditions.push("a.priority = ?");
    binds.push(filter.priority);
  }
  if (filter.category !== undefined) {
    conditions.push("a.category = ?");
    binds.push(filter.category);
  }
  if (filter.competitorId !== undefined) {
    conditions.push("k.id = ?");
    binds.push(filter.competitorId);
  }
  if (filter.pageId !== undefined) {
    conditions.push("p.id = ?");
    binds.push(filter.pageId);
  }
  return { where: conditions.join(" AND "), binds };
}

export async function getReviewState(
  db: D1Database,
  analysisId: number,
): Promise<ReviewState> {
  const state = await db
    .prepare(
      "SELECT state FROM review_actions WHERE analysis_id = ? ORDER BY id DESC LIMIT 1",
    )
    .bind(analysisId)
    .first<string>("state");
  return state === null ? "pending" : toReviewState(state);
}

// Appends a review action. The history is never edited: a change of mind is a new action, and repeating the current
// state is accepted only with a note (an annotation). The insert checks that rule itself, so two quick taps on the
// same button record one action.
export async function recordReview(
  db: D1Database,
  analysisId: number,
  input: { state: ReviewState; note: string },
  now: string,
): Promise<RecordReviewResult> {
  const analysis = await db
    .prepare("SELECT status FROM ai_analyses WHERE id = ?")
    .bind(analysisId)
    .first<string>("status");
  if (analysis === null) return { status: "not_found" };
  if (analysis !== "succeeded")
    return { status: "not_reviewable", analysisStatus: analysis };

  const result = await db
    .prepare(
      "INSERT INTO review_actions (analysis_id, state, note, created_at) " +
        "SELECT ?, ?, ?, ? WHERE ? <> '' OR " +
        "COALESCE((SELECT state FROM review_actions WHERE analysis_id = ? ORDER BY id DESC LIMIT 1), 'pending') <> ?",
    )
    .bind(
      analysisId,
      input.state,
      input.note,
      now,
      input.note,
      analysisId,
      input.state,
    )
    .run();
  if (result.meta.changes === 0)
    return { status: "unchanged", state: await getReviewState(db, analysisId) };
  return {
    status: "recorded",
    action: {
      id: result.meta.last_row_id,
      analysisId,
      state: input.state,
      note: input.note,
      createdAt: now,
    },
  };
}

// Oldest first, so the list reads as a timeline. Null when the analysis does not exist.
export async function listReviewHistory(
  db: D1Database,
  analysisId: number,
): Promise<ReviewHistory | null> {
  const exists = await db
    .prepare("SELECT 1 AS found FROM ai_analyses WHERE id = ?")
    .bind(analysisId)
    .first<{ found: number }>();
  if (exists === null) return null;
  const result = await db
    .prepare(
      "SELECT id, analysis_id, state, note, created_at FROM review_actions WHERE analysis_id = ? ORDER BY id",
    )
    .bind(analysisId)
    .all<ActionRow>();
  const actions = result.results.map(toAction);
  return {
    currentState: actions[actions.length - 1]?.state ?? "pending",
    actions,
  };
}

export async function listReviewQueue(
  db: D1Database,
  filter: ReviewQueueFilter,
): Promise<ReviewQueuePage> {
  const limit = Math.min(
    Math.max(filter.limit ?? DEFAULT_QUEUE_LIMIT, 1),
    MAX_QUEUE_LIMIT,
  );
  const { where, binds } = queueConditions(filter, true);
  const paging = filter.before === undefined ? "" : " AND a.id < ?";
  if (filter.before !== undefined) binds.push(filter.before);
  const result = await db
    .prepare(
      "SELECT a.id, a.change_id, a.title, a.category, a.priority, a.confidence, a.created_at, " +
        "p.id AS page_id, p.url AS page_url, p.label AS page_label, k.id AS competitor_id, k.name AS competitor_name, " +
        `${SIGNIFICANT} AS significant, ${SUPERSEDED} AS superseded, ` +
        "COALESCE(r.state, 'pending') AS review_state, r.note AS review_note, r.created_at AS reviewed_at " +
        `${REVIEW_FROM} WHERE ${where}${paging} ORDER BY a.id DESC LIMIT ?`,
    )
    .bind(...binds, limit + 1)
    .all<{
      id: number;
      change_id: number;
      title: string | null;
      category: string | null;
      priority: string | null;
      confidence: number | null;
      created_at: string;
      page_id: number;
      page_url: string;
      page_label: string;
      competitor_id: number;
      competitor_name: string;
      significant: number;
      superseded: number;
      review_state: string;
      review_note: string | null;
      reviewed_at: string | null;
    }>();
  const rows = result.results.slice(0, limit);
  const items = rows.map(
    (row): ReviewQueueItem => ({
      analysisId: row.id,
      changeId: row.change_id,
      pageId: row.page_id,
      pageUrl: row.page_url,
      pageLabel: row.page_label,
      competitorId: row.competitor_id,
      competitorName: row.competitor_name,
      title: row.title,
      category: row.category,
      priority: row.priority,
      confidence: row.confidence,
      significant: row.significant === 1,
      superseded: row.superseded === 1,
      reviewState: toReviewState(row.review_state),
      reviewNote: row.review_note,
      reviewedAt: row.reviewed_at,
      createdAt: row.created_at,
    }),
  );
  const last = rows[rows.length - 1];
  return {
    items,
    nextCursor: result.results.length > limit && last ? last.id : null,
  };
}

// Counts per review state, with the same visibility rules as the queue but no other filters.
export async function countReviewStates(
  db: D1Database,
  options: { includeMinor?: boolean; includeSuperseded?: boolean } = {},
): Promise<ReviewCounts> {
  const { where, binds } = queueConditions(options, false);
  const result = await db
    .prepare(
      `SELECT COALESCE(r.state, 'pending') AS review_state, COUNT(*) AS total ${REVIEW_FROM} WHERE ${where} GROUP BY review_state`,
    )
    .bind(...binds)
    .all<{ review_state: string; total: number }>();
  const counts: ReviewCounts = {
    pending: 0,
    approved: 0,
    rejected: 0,
    needs_review: 0,
  };
  for (const row of result.results)
    counts[toReviewState(row.review_state)] = row.total;
  return counts;
}

export type ReviewedScope = { pageId: number } | { competitorId: number };

// Number of analyses beneath a page or competitor that have at least one human review action. Deleting the page or
// competitor would remove them together with their review history.
export async function countReviewedFindings(
  db: D1Database,
  scope: ReviewedScope,
): Promise<number> {
  const [condition, id] =
    "pageId" in scope
      ? ["c.monitored_page_id = ?", scope.pageId]
      : ["p.competitor_id = ?", scope.competitorId];
  const row = await db
    .prepare(
      "SELECT COUNT(DISTINCT ra.analysis_id) AS total FROM review_actions ra " +
        "JOIN ai_analyses a ON a.id = ra.analysis_id JOIN changes c ON c.id = a.change_id " +
        `JOIN monitored_pages p ON p.id = c.monitored_page_id WHERE ${condition}`,
    )
    .bind(id)
    .first<{ total: number }>();
  return row?.total ?? 0;
}

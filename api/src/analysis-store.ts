// FILE: api/src/analysis-store.ts
// Data access for AI analysis: change context, saved analyses, and the history that the agent's tools can read.

export interface ChangeContext {
  changeId: number;
  pageId: number;
  pageUrl: string;
  pageLabel: string;
  pageCategory: string;
  competitorName: string;
  competitorNotes: string;
  fromSnapshotId: number | null;
  toSnapshotId: number;
  changeTypes: string[];
  score: number;
  analysisState: string;
  detectedAt: string;
  diff: unknown;
}

export interface SaveAnalysisInput {
  changeId: number;
  status: "succeeded" | "failed" | "invalid_output";
  model: string;
  promptVersion: string;
  title: string | null;
  category: string | null;
  priority: string | null;
  confidence: number | null;
  outputJson: string | null;
  error: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
  neuronsEstimate: number | null;
  createdAt: string;
  changeState: "completed" | "failed";
}

export interface AnalysisSummary {
  id: number;
  changeId: number;
  status: string;
  title: string | null;
  category: string | null;
  priority: string | null;
  confidence: number | null;
  model: string;
  promptVersion: string;
  reviewState: string;
  createdAt: string;
}

// A finding as the analysis model sees it: the review state plus the newest review note, if any.
export interface RecentFinding extends AnalysisSummary {
  reviewNote: string | null;
}

export interface AnalysisDetail extends AnalysisSummary {
  output: unknown;
  error: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
  neuronsEstimate: number | null;
}

interface AnalysisRow {
  id: number;
  change_id: number;
  status: string;
  title: string | null;
  category: string | null;
  priority: string | null;
  confidence: number | null;
  model: string;
  prompt_version: string;
  review_state: string | null;
  created_at: string;
  output_json?: string | null;
  error?: string | null;
  tokens_in?: number | null;
  tokens_out?: number | null;
  neurons_estimate?: number | null;
}

const REVIEW_STATE =
  "(SELECT state FROM review_actions r WHERE r.analysis_id = a.id ORDER BY r.id DESC LIMIT 1)";

function toSummary(row: AnalysisRow): AnalysisSummary {
  return {
    id: row.id,
    changeId: row.change_id,
    status: row.status,
    title: row.title,
    category: row.category,
    priority: row.priority,
    confidence: row.confidence,
    model: row.model,
    promptVersion: row.prompt_version,
    reviewState: row.review_state ?? "pending",
    createdAt: row.created_at,
  };
}

export async function getChangeContext(
  db: D1Database,
  changeId: number,
): Promise<ChangeContext | null> {
  const row = await db
    .prepare(
      "SELECT c.id, c.monitored_page_id, c.from_snapshot_id, c.to_snapshot_id, c.change_type, c.significance_score, c.analysis_state, c.detected_at, c.diff_json, " +
        "p.url, p.label, p.category, k.name AS competitor_name, k.notes AS competitor_notes " +
        "FROM changes c JOIN monitored_pages p ON p.id = c.monitored_page_id JOIN competitors k ON k.id = p.competitor_id WHERE c.id = ?",
    )
    .bind(changeId)
    .first<{
      id: number;
      monitored_page_id: number;
      from_snapshot_id: number | null;
      to_snapshot_id: number;
      change_type: string;
      significance_score: number;
      analysis_state: string;
      detected_at: string;
      diff_json: string;
      url: string;
      label: string;
      category: string;
      competitor_name: string;
      competitor_notes: string;
    }>();
  if (!row) return null;
  return {
    changeId: row.id,
    pageId: row.monitored_page_id,
    pageUrl: row.url,
    pageLabel: row.label,
    pageCategory: row.category,
    competitorName: row.competitor_name,
    competitorNotes: row.competitor_notes,
    fromSnapshotId: row.from_snapshot_id,
    toSnapshotId: row.to_snapshot_id,
    changeTypes: row.change_type.split(","),
    score: row.significance_score,
    analysisState: row.analysis_state,
    detectedAt: row.detected_at,
    diff: JSON.parse(row.diff_json) as unknown,
  };
}

// Stores the analysis and the change's new analysis state together.
export async function saveAnalysis(
  db: D1Database,
  input: SaveAnalysisInput,
): Promise<number> {
  const results = await db.batch([
    db
      .prepare(
        "INSERT INTO ai_analyses (change_id, status, model, prompt_version, title, category, priority, confidence, output_json, error, tokens_in, tokens_out, neurons_estimate, created_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        input.changeId,
        input.status,
        input.model,
        input.promptVersion,
        input.title,
        input.category,
        input.priority,
        input.confidence,
        input.outputJson,
        input.error,
        input.tokensIn,
        input.tokensOut,
        input.neuronsEstimate,
        input.createdAt,
      ),
    db
      .prepare("UPDATE changes SET analysis_state = ? WHERE id = ?")
      .bind(input.changeState, input.changeId),
  ]);
  const analysisId = results[0]?.meta.last_row_id;
  if (!analysisId) throw new Error("Analysis was not stored.");
  return analysisId;
}

// The note of the newest review action is the owner's latest comment (an empty note counts as none), so a reason
// written for an earlier decision never outlives a later one.
const REVIEW_NOTE =
  "(SELECT NULLIF(note, '') FROM review_actions r WHERE r.analysis_id = a.id ORDER BY r.id DESC LIMIT 1)";

export async function listRecentFindings(
  db: D1Database,
  pageId: number,
  limit: number,
): Promise<RecentFinding[]> {
  const result = await db
    .prepare(
      `SELECT a.id, a.change_id, a.status, a.title, a.category, a.priority, a.confidence, a.model, a.prompt_version, a.created_at, ${REVIEW_STATE} AS review_state, ${REVIEW_NOTE} AS review_note ` +
        "FROM ai_analyses a JOIN changes c ON c.id = a.change_id WHERE c.monitored_page_id = ? AND a.status = 'succeeded' ORDER BY a.id DESC LIMIT ?",
    )
    .bind(pageId, limit)
    .all<AnalysisRow & { review_note: string | null }>();
  return result.results.map((row) => ({
    ...toSummary(row),
    reviewNote: row.review_note,
  }));
}

export async function listAnalysesForChange(
  db: D1Database,
  changeId: number,
): Promise<AnalysisSummary[]> {
  const result = await db
    .prepare(
      `SELECT a.id, a.change_id, a.status, a.title, a.category, a.priority, a.confidence, a.model, a.prompt_version, a.created_at, ${REVIEW_STATE} AS review_state ` +
        "FROM ai_analyses a WHERE a.change_id = ? ORDER BY a.id DESC",
    )
    .bind(changeId)
    .all<AnalysisRow>();
  return result.results.map(toSummary);
}

export async function getAnalysis(
  db: D1Database,
  id: number,
): Promise<AnalysisDetail | null> {
  const row = await db
    .prepare(
      `SELECT a.id, a.change_id, a.status, a.title, a.category, a.priority, a.confidence, a.model, a.prompt_version, a.created_at, a.output_json, a.error, a.tokens_in, a.tokens_out, a.neurons_estimate, ${REVIEW_STATE} AS review_state ` +
        "FROM ai_analyses a WHERE a.id = ?",
    )
    .bind(id)
    .first<AnalysisRow>();
  if (!row) return null;
  return {
    ...toSummary(row),
    output: row.output_json ? (JSON.parse(row.output_json) as unknown) : null,
    error: row.error ?? null,
    tokensIn: row.tokens_in ?? null,
    tokensOut: row.tokens_out ?? null,
    neuronsEstimate: row.neurons_estimate ?? null,
  };
}

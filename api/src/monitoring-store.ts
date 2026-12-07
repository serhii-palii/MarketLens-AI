// FILE: api/src/monitoring-store.ts
// Data access for page checks: runs, snapshots, page scheduling state, and the robots.txt cache.
import { SIGNIFICANCE_THRESHOLD } from "./change-detection";
import type { RobotsCache, RobotsEntry } from "./collection";

export interface PageToCheck {
  id: number;
  url: string;
  checkIntervalHours: number;
  consecutiveFailures: number;
  baselineSnapshotId: number | null;
  pendingSnapshotId: number | null;
}

export interface SnapshotInput {
  pageId: number;
  runId: number;
  contentHash: string;
  finalUrl: string;
  canonicalUrl: string | null;
  title: string;
  metaDescription: string;
  headings: string[];
  links: string[];
  mainText: string;
  httpStatus: number;
  htmlBytes: number;
  truncated: boolean;
  fetchedAt: string;
}

export interface SnapshotSummary {
  id: number;
  fetchedAt: string;
  contentHash: string;
  title: string;
  httpStatus: number;
  htmlBytes: number;
  truncated: boolean;
}

export interface SnapshotDetail extends SnapshotSummary {
  pageId: number;
  finalUrl: string;
  canonicalUrl: string | null;
  metaDescription: string;
  headings: string[];
  links: string[];
  mainText: string;
}

export type RunTrigger = "manual" | "scheduled" | "demo";

export interface RunSummary {
  status: "succeeded" | "failed";
  snapshotsCreated: number;
  changesFound: number;
  errorSummary: string | null;
  finishedAt: string;
}

export async function getPageToCheck(
  db: D1Database,
  id: number,
): Promise<PageToCheck | null> {
  const row = await db
    .prepare(
      "SELECT id, url, check_interval_hours, consecutive_failures, baseline_snapshot_id, pending_snapshot_id FROM monitored_pages WHERE id = ?",
    )
    .bind(id)
    .first<{
      id: number;
      url: string;
      check_interval_hours: number;
      consecutive_failures: number;
      baseline_snapshot_id: number | null;
      pending_snapshot_id: number | null;
    }>();
  return row
    ? {
        id: row.id,
        url: row.url,
        checkIntervalHours: row.check_interval_hours,
        consecutiveFailures: row.consecutive_failures,
        baselineSnapshotId: row.baseline_snapshot_id,
        pendingSnapshotId: row.pending_snapshot_id,
      }
    : null;
}

export async function createRun(
  db: D1Database,
  trigger: RunTrigger,
  startedAt: string,
): Promise<number> {
  const row = await db
    .prepare(
      "INSERT INTO monitoring_runs (trigger_type, started_at) VALUES (?, ?) RETURNING id",
    )
    .bind(trigger, startedAt)
    .first<{ id: number }>();
  if (!row) throw new Error("Monitoring run was not created.");
  return row.id;
}

export async function finishRun(
  db: D1Database,
  runId: number,
  summary: RunSummary,
): Promise<void> {
  await db
    .prepare(
      "UPDATE monitoring_runs SET status = ?, finished_at = ?, pages_checked = 1, snapshots_created = ?, changes_found = ?, error_count = ?, error_summary = ? WHERE id = ?",
    )
    .bind(
      summary.status,
      summary.finishedAt,
      summary.snapshotsCreated,
      summary.changesFound,
      summary.errorSummary ? 1 : 0,
      summary.errorSummary,
      runId,
    )
    .run();
}

// Written before the page is fetched: it counts the attempt as a failure and postpones the next check, so a run that
// is cut off (for example by a resource limit) leaves the page backed off instead of immediately due again.
export async function markAttempt(
  db: D1Database,
  input: {
    pageId: number;
    domainScope: string;
    day: string;
    nextCheckAt: string;
    now: string;
  },
): Promise<void> {
  await db.batch([
    db
      .prepare(
        "UPDATE monitored_pages SET last_attempt_at = ?, consecutive_failures = consecutive_failures + 1, next_check_at = ?, updated_at = ? WHERE id = ?",
      )
      .bind(input.now, input.nextCheckAt, input.now, input.pageId),
    db
      .prepare(
        "INSERT INTO usage_counters (day, scope, metric, value) VALUES (?, ?, 'fetches', 1) ON CONFLICT (day, scope, metric) DO UPDATE SET value = value + 1",
      )
      .bind(input.day, input.domainScope),
  ]);
}

export async function recordFailure(
  db: D1Database,
  input: {
    pageId: number;
    reason: string;
    httpStatus: number | null;
    now: string;
  },
): Promise<void> {
  await db
    .prepare(
      "UPDATE monitored_pages SET last_error = ?, last_http_status = ?, updated_at = ? WHERE id = ?",
    )
    .bind(input.reason, input.httpStatus, input.now, input.pageId)
    .run();
}

// Postpones a page without counting an attempt (used when a daily limit is reached).
export async function postponePage(
  db: D1Database,
  input: { pageId: number; reason: string; nextCheckAt: string; now: string },
): Promise<void> {
  await db
    .prepare(
      "UPDATE monitored_pages SET last_error = ?, next_check_at = ?, updated_at = ? WHERE id = ?",
    )
    .bind(input.reason, input.nextCheckAt, input.now, input.pageId)
    .run();
}

// What a successful check records about the page itself, whatever it concluded about the content.
export interface Observation {
  pageId: number;
  httpStatus: number;
  contentHash: string;
  canonicalUrl: string | null;
  now: string;
  nextCheckAt: string;
}

const OBSERVATION_SET =
  "last_content_hash = ?, canonical_url = ?, last_checked_at = ?, last_http_status = ?, consecutive_failures = 0, last_error = NULL, next_check_at = ?, updated_at = ?";

const observationValues = (o: Observation): unknown[] => [
  o.contentHash,
  o.canonicalUrl,
  o.now,
  o.httpStatus,
  o.nextCheckAt,
  o.now,
];

export interface RecentSnapshot {
  id: number;
  contentHash: string;
}

export async function listRecentSnapshots(
  db: D1Database,
  pageId: number,
  limit: number,
): Promise<RecentSnapshot[]> {
  const result = await db
    .prepare(
      "SELECT id, content_hash FROM snapshots WHERE monitored_page_id = ? ORDER BY id DESC LIMIT ?",
    )
    .bind(pageId, limit)
    .all<{ id: number; content_hash: string }>();
  return result.results.map((row) => ({
    id: row.id,
    contentHash: row.content_hash,
  }));
}

// Records a check that matched a snapshot we already hold. pendingSnapshotId null clears any pending candidate.
export async function recordObservation(
  db: D1Database,
  observation: Observation,
  pendingSnapshotId: number | null,
): Promise<void> {
  await db
    .prepare(
      `UPDATE monitored_pages SET ${OBSERVATION_SET}, pending_snapshot_id = ? WHERE id = ?`,
    )
    .bind(
      ...observationValues(observation),
      pendingSnapshotId,
      observation.pageId,
    )
    .run();
}

// Stores a new snapshot and makes it the page's confirmed version (first sighting) or its pending candidate.
export async function recordNewSnapshot(
  db: D1Database,
  snapshot: SnapshotInput,
  observation: Observation,
  role: "baseline" | "pending",
): Promise<number> {
  const pointer =
    role === "baseline"
      ? "baseline_snapshot_id = last_insert_rowid(), pending_snapshot_id = NULL"
      : "pending_snapshot_id = last_insert_rowid()";
  const results = await db.batch([
    db
      .prepare(
        "INSERT INTO snapshots (monitored_page_id, run_id, content_hash, final_url, canonical_url, title, meta_description, headings_json, links_json, main_text, http_status, html_bytes, truncated, fetched_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        snapshot.pageId,
        snapshot.runId,
        snapshot.contentHash,
        snapshot.finalUrl,
        snapshot.canonicalUrl,
        snapshot.title,
        snapshot.metaDescription,
        JSON.stringify(snapshot.headings),
        JSON.stringify(snapshot.links),
        snapshot.mainText,
        snapshot.httpStatus,
        snapshot.htmlBytes,
        snapshot.truncated ? 1 : 0,
        snapshot.fetchedAt,
      ),
    db
      .prepare(
        `UPDATE monitored_pages SET ${OBSERVATION_SET}, ${pointer} WHERE id = ?`,
      )
      .bind(...observationValues(observation), observation.pageId),
  ]);
  const snapshotId = results[0]?.meta.last_row_id;
  if (!snapshotId) throw new Error("Snapshot was not stored.");
  return snapshotId;
}

export interface ChangeInput {
  pageId: number;
  fromSnapshotId: number;
  toSnapshotId: number;
  changeType: string;
  diffJson: string;
  score: number;
  analysisState: "pending" | "skipped";
  detectedAt: string;
}

// Records a confirmed change and moves the page's confirmed version forward, together.
export async function confirmChange(
  db: D1Database,
  change: ChangeInput,
  observation: Observation,
): Promise<number> {
  const results = await db.batch([
    db
      .prepare(
        "INSERT INTO changes (monitored_page_id, from_snapshot_id, to_snapshot_id, change_type, diff_json, significance_score, analysis_state, detected_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        change.pageId,
        change.fromSnapshotId,
        change.toSnapshotId,
        change.changeType,
        change.diffJson,
        change.score,
        change.analysisState,
        change.detectedAt,
      ),
    db
      .prepare(
        `UPDATE monitored_pages SET ${OBSERVATION_SET}, baseline_snapshot_id = ?, pending_snapshot_id = NULL WHERE id = ?`,
      )
      .bind(
        ...observationValues(observation),
        change.toSnapshotId,
        observation.pageId,
      ),
  ]);
  const changeId = results[0]?.meta.last_row_id;
  if (!changeId) throw new Error("Change was not stored.");
  return changeId;
}

// True when this snapshot already took part in a confirmed change of the page (as the old or the new version).
export async function snapshotHasHistory(
  db: D1Database,
  pageId: number,
  snapshotId: number,
): Promise<boolean> {
  const row = await db
    .prepare(
      "SELECT 1 AS found FROM changes WHERE monitored_page_id = ? AND (to_snapshot_id = ? OR from_snapshot_id = ?) LIMIT 1",
    )
    .bind(pageId, snapshotId, snapshotId)
    .first<{ found: number }>();
  return row !== null;
}

export interface SnapshotContent {
  title: string;
  metaDescription: string;
  headings: string[];
  paragraphs: string[];
}

export async function getSnapshotContent(
  db: D1Database,
  id: number,
): Promise<SnapshotContent | null> {
  const row = await db
    .prepare(
      "SELECT title, meta_description, headings_json, main_text FROM snapshots WHERE id = ?",
    )
    .bind(id)
    .first<{
      title: string;
      meta_description: string;
      headings_json: string;
      main_text: string;
    }>();
  if (!row) return null;
  return {
    title: row.title,
    metaDescription: row.meta_description,
    headings: JSON.parse(row.headings_json) as string[],
    paragraphs: row.main_text.split("\n"),
  };
}

export interface ChangeSummary {
  id: number;
  pageId: number;
  fromSnapshotId: number | null;
  toSnapshotId: number;
  types: string[];
  score: number;
  significant: boolean;
  analysisState: string;
  detectedAt: string;
}

export interface ChangeDetail extends ChangeSummary {
  diff: unknown;
}

interface ChangeRow {
  id: number;
  monitored_page_id: number;
  from_snapshot_id: number | null;
  to_snapshot_id: number;
  change_type: string;
  significance_score: number;
  analysis_state: string;
  detected_at: string;
  diff_json?: string;
}

function toChangeSummary(row: ChangeRow): ChangeSummary {
  const types = row.change_type.split(",");
  return {
    id: row.id,
    pageId: row.monitored_page_id,
    fromSnapshotId: row.from_snapshot_id,
    toSnapshotId: row.to_snapshot_id,
    types,
    score: row.significance_score,
    // Judged from the stored score, not the analysis state: analyzing a minor change by hand moves it to "completed"
    // without making it significant. Revisits are kept for the record but never count as significant.
    significant:
      row.significance_score >= SIGNIFICANCE_THRESHOLD &&
      !types.includes("revisit"),
    analysisState: row.analysis_state,
    detectedAt: row.detected_at,
  };
}

export async function listChanges(
  db: D1Database,
  pageId: number,
  limit = 50,
): Promise<ChangeSummary[]> {
  const result = await db
    .prepare(
      "SELECT id, monitored_page_id, from_snapshot_id, to_snapshot_id, change_type, significance_score, analysis_state, detected_at FROM changes WHERE monitored_page_id = ? ORDER BY id DESC LIMIT ?",
    )
    .bind(pageId, limit)
    .all<ChangeRow>();
  return result.results.map(toChangeSummary);
}

export async function getChange(
  db: D1Database,
  id: number,
): Promise<ChangeDetail | null> {
  const row = await db
    .prepare(
      "SELECT id, monitored_page_id, from_snapshot_id, to_snapshot_id, change_type, significance_score, analysis_state, detected_at, diff_json FROM changes WHERE id = ?",
    )
    .bind(id)
    .first<ChangeRow>();
  return row
    ? {
        ...toChangeSummary(row),
        diff: JSON.parse(row.diff_json ?? "{}") as unknown,
      }
    : null;
}

interface SnapshotRow {
  id: number;
  monitored_page_id: number;
  fetched_at: string;
  content_hash: string;
  title: string;
  http_status: number;
  html_bytes: number;
  truncated: number;
  final_url?: string;
  canonical_url?: string | null;
  meta_description?: string;
  headings_json?: string;
  links_json?: string;
  main_text?: string;
}

function toSummary(row: SnapshotRow): SnapshotSummary {
  return {
    id: row.id,
    fetchedAt: row.fetched_at,
    contentHash: row.content_hash,
    title: row.title,
    httpStatus: row.http_status,
    htmlBytes: row.html_bytes,
    truncated: row.truncated === 1,
  };
}

export async function listSnapshots(
  db: D1Database,
  pageId: number,
  limit = 50,
): Promise<SnapshotSummary[]> {
  const result = await db
    .prepare(
      "SELECT id, monitored_page_id, fetched_at, content_hash, title, http_status, html_bytes, truncated FROM snapshots WHERE monitored_page_id = ? ORDER BY id DESC LIMIT ?",
    )
    .bind(pageId, limit)
    .all<SnapshotRow>();
  return result.results.map(toSummary);
}

export async function getSnapshot(
  db: D1Database,
  id: number,
): Promise<SnapshotDetail | null> {
  const row = await db
    .prepare(
      "SELECT id, monitored_page_id, fetched_at, content_hash, title, http_status, html_bytes, truncated, final_url, canonical_url, meta_description, headings_json, links_json, main_text FROM snapshots WHERE id = ?",
    )
    .bind(id)
    .first<SnapshotRow>();
  if (!row) return null;
  return {
    ...toSummary(row),
    pageId: row.monitored_page_id,
    finalUrl: row.final_url ?? "",
    canonicalUrl: row.canonical_url ?? null,
    metaDescription: row.meta_description ?? "",
    headings: JSON.parse(row.headings_json ?? "[]") as string[],
    links: JSON.parse(row.links_json ?? "[]") as string[],
    mainText: row.main_text ?? "",
  };
}

export function createRobotsCache(db: D1Database): RobotsCache {
  return {
    async get(origin) {
      const row = await db
        .prepare(
          "SELECT robots_kind, robots_text, fetched_at_ms FROM domain_policies WHERE origin = ?",
        )
        .bind(origin)
        .first<{
          robots_kind: "rules" | "allow_all";
          robots_text: string;
          fetched_at_ms: number;
        }>();
      return row
        ? {
            kind: row.robots_kind,
            text: row.robots_text,
            fetchedAtMs: row.fetched_at_ms,
          }
        : null;
    },
    async set(origin, entry: RobotsEntry) {
      await db
        .prepare(
          "INSERT INTO domain_policies (origin, robots_kind, robots_text, fetched_at_ms) VALUES (?, ?, ?, ?) " +
            "ON CONFLICT (origin) DO UPDATE SET robots_kind = excluded.robots_kind, robots_text = excluded.robots_text, fetched_at_ms = excluded.fetched_at_ms",
        )
        .bind(origin, entry.kind, entry.text, entry.fetchedAtMs)
        .run();
    },
  };
}

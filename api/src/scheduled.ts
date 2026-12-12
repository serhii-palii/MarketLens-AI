// FILE: api/src/scheduled.ts
// Scheduled work: one bounded unit per cron tick (a due page check, otherwise one pending analysis), plus a status report.
import {
  DEFAULT_DAILY_NEURON_CAP,
  DEFAULT_MODEL,
  MODELS,
  analyzeChange,
  type AiRunner,
} from "./analysis-agent";
import { collectPage } from "./collection";
import { checkMonitoredPage } from "./monitoring";
import { createRobotsCache } from "./monitoring-store";

// A page check stops after 25 seconds, so a run that is still "running" after this long was cut off.
export const ABANDONED_AFTER_MINUTES = 3;
export const DEFAULT_STATUS_WINDOW_HOURS = 48;
export const MAX_STATUS_WINDOW_HOURS = 168;

export type TickResult =
  | { action: "disabled" }
  | { action: "idle" }
  | { action: "check"; pageId: number; outcome: string }
  | { action: "analysis"; changeId: number; outcome: string }
  | { action: "error"; message: string };

export interface TickDeps {
  now: () => Date;
  check: (db: D1Database, pageId: number) => Promise<string>;
  analyze: (db: D1Database, changeId: number) => Promise<string>;
}

export function productionDeps(env: Env): TickDeps {
  return {
    now: () => new Date(),
    check: async (db, pageId) => {
      const result = await checkMonitoredPage(db, pageId, "scheduled", {
        // The wrapper calls the global fetch without a receiver object, which the Workers runtime requires.
        collect: (url) =>
          collectPage(url, {
            fetch: (input, init) => fetch(input, init),
            robots: createRobotsCache(db),
          }),
        now: () => new Date(),
      });
      if (!result) return "page_not_found";
      return result.reason
        ? `${result.outcome}:${result.reason}`
        : result.outcome;
    },
    analyze: async (db, changeId) => {
      const modelKey = env.AI_MODEL ?? DEFAULT_MODEL;
      if (!MODELS[modelKey]) return "unknown_model";
      const configuredCap = Number(env.AI_DAILY_NEURON_CAP);
      const result = await analyzeChange(db, changeId, {
        // The typed binding only accepts known model names; the model is chosen from the configured list at run time.
        ai: env.AI as unknown as AiRunner,
        now: () => new Date(),
        nonce: () => crypto.randomUUID().replaceAll("-", "").slice(0, 16),
        modelKey,
        dailyNeuronCap:
          Number.isFinite(configuredCap) && configuredCap > 0
            ? configuredCap
            : DEFAULT_DAILY_NEURON_CAP,
      });
      return result.status;
    },
  };
}

// The page that has been due the longest. Inactive pages and pages of inactive competitors are skipped.
async function nextDuePageId(
  db: D1Database,
  nowIso: string,
): Promise<number | null> {
  return db
    .prepare(
      "SELECT p.id FROM monitored_pages p JOIN competitors k ON k.id = p.competitor_id " +
        "WHERE p.is_active = 1 AND k.is_active = 1 AND p.next_check_at IS NOT NULL AND p.next_check_at <= ? " +
        "ORDER BY p.next_check_at, p.id LIMIT 1",
    )
    .bind(nowIso)
    .first<number>("id");
}

async function nextPendingChangeId(db: D1Database): Promise<number | null> {
  return db
    .prepare(
      "SELECT id FROM changes WHERE analysis_state = 'pending' ORDER BY id LIMIT 1",
    )
    .first<number>("id");
}

// One cron tick does at most one thing, so its cost stays bounded: a page check if one is due, otherwise one analysis.
// The feature is off unless SCHEDULED_CHECKS is "on". Failures are returned, never thrown.
export async function runScheduledTick(
  env: Env,
  deps: TickDeps = productionDeps(env),
): Promise<TickResult> {
  if (env.SCHEDULED_CHECKS !== "on") return { action: "disabled" };
  const db = env.DB_PRIVATE;
  try {
    const pageId = await nextDuePageId(db, deps.now().toISOString());
    if (pageId !== null)
      return { action: "check", pageId, outcome: await deps.check(db, pageId) };
    const changeId = await nextPendingChangeId(db);
    if (changeId !== null)
      return {
        action: "analysis",
        changeId,
        outcome: await deps.analyze(db, changeId),
      };
    return { action: "idle" };
  } catch (error) {
    return {
      action: "error",
      message: error instanceof Error ? error.message.slice(0, 200) : "unknown",
    };
  }
}

export interface ScheduleStatus {
  enabled: boolean;
  windowHours: number;
  scheduledRuns: {
    total: number;
    succeeded: number;
    partial: number;
    failed: number;
    running: number;
    // Runs that never finished: the invocation was cut off (for example by a resource limit).
    abandoned: number;
  };
  errorReasons: { reason: string; count: number }[];
  lastScheduledRunAt: string | null;
  duePages: number;
  pendingAnalyses: number;
  analysesInWindow: number;
  // Local page numbers only: pages whose recent attempts keep failing.
  pagesWithRepeatedFailures: { pageId: number; consecutiveFailures: number }[];
}

const addMinutes = (date: Date, minutes: number): string =>
  new Date(date.getTime() + minutes * 60_000).toISOString();

export async function getScheduleStatus(
  db: D1Database,
  env: Env,
  now: Date,
  windowHours: number,
): Promise<ScheduleStatus> {
  const nowIso = now.toISOString();
  const since = addMinutes(now, -windowHours * 60);
  const abandonedBefore = addMinutes(now, -ABANDONED_AFTER_MINUTES);

  const [runs, reasons, last, due, pending, analyses, failing] =
    await Promise.all([
      db
        .prepare(
          "SELECT status, COUNT(*) AS total, SUM(CASE WHEN status = 'running' AND started_at < ? THEN 1 ELSE 0 END) AS abandoned " +
            "FROM monitoring_runs WHERE trigger_type = 'scheduled' AND started_at >= ? GROUP BY status",
        )
        .bind(abandonedBefore, since)
        .all<{ status: string; total: number; abandoned: number }>(),
      db
        .prepare(
          "SELECT error_summary AS reason, COUNT(*) AS total FROM monitoring_runs " +
            "WHERE trigger_type = 'scheduled' AND started_at >= ? AND error_summary IS NOT NULL " +
            "GROUP BY error_summary ORDER BY total DESC, error_summary LIMIT 10",
        )
        .bind(since)
        .all<{ reason: string; total: number }>(),
      db
        .prepare(
          "SELECT MAX(started_at) AS last FROM monitoring_runs WHERE trigger_type = 'scheduled'",
        )
        .first<{ last: string | null }>(),
      db
        .prepare(
          "SELECT COUNT(*) AS total FROM monitored_pages p JOIN competitors k ON k.id = p.competitor_id " +
            "WHERE p.is_active = 1 AND k.is_active = 1 AND p.next_check_at IS NOT NULL AND p.next_check_at <= ?",
        )
        .bind(nowIso)
        .first<{ total: number }>(),
      db
        .prepare(
          "SELECT COUNT(*) AS total FROM changes WHERE analysis_state = 'pending'",
        )
        .first<{ total: number }>(),
      db
        .prepare(
          "SELECT COUNT(*) AS total FROM ai_analyses WHERE created_at >= ?",
        )
        .bind(since)
        .first<{ total: number }>(),
      db
        .prepare(
          "SELECT id, consecutive_failures FROM monitored_pages WHERE consecutive_failures >= 3 " +
            "ORDER BY consecutive_failures DESC, id LIMIT 5",
        )
        .all<{ id: number; consecutive_failures: number }>(),
    ]);

  const byStatus = (status: string): number =>
    runs.results.find((row) => row.status === status)?.total ?? 0;
  return {
    enabled: env.SCHEDULED_CHECKS === "on",
    windowHours,
    scheduledRuns: {
      total: runs.results.reduce((sum, row) => sum + row.total, 0),
      succeeded: byStatus("succeeded"),
      partial: byStatus("partial"),
      failed: byStatus("failed"),
      running: byStatus("running"),
      abandoned: runs.results.reduce(
        (sum, row) => sum + (row.abandoned ?? 0),
        0,
      ),
    },
    errorReasons: reasons.results.map((row) => ({
      reason: row.reason,
      count: row.total,
    })),
    lastScheduledRunAt: last?.last ?? null,
    duePages: due?.total ?? 0,
    pendingAnalyses: pending?.total ?? 0,
    analysesInWindow: analyses?.total ?? 0,
    pagesWithRepeatedFailures: failing.results.map((row) => ({
      pageId: row.id,
      consecutiveFailures: row.consecutive_failures,
    })),
  };
}

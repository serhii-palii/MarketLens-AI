// FILE: api/src/scheduled.test.ts
// Tests for the cron tick (what it picks, what it skips, how it fails) and the scheduled monitoring status.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "./api-routes";
import { createSessionToken } from "./owner-auth";
import {
  ABANDONED_AFTER_MINUTES,
  getScheduleStatus,
  runScheduledTick,
  type TickDeps,
} from "./scheduled";
import {
  createTestDatabase,
  noAi,
  seedAnalysis,
  type TestDatabase,
} from "./test-database";
import worker from "./worker";

const SESSION_SECRET = "b2".repeat(32);
const NOW = new Date("2026-12-12T12:00:00.000Z");
const minutesAgo = (minutes: number): string =>
  new Date(NOW.getTime() - minutes * 60_000).toISOString();

let testDb: TestDatabase;
let env: Env;
let deps: TickDeps;
let check: ReturnType<typeof vi.fn<TickDeps["check"]>>;
let analyze: ReturnType<typeof vi.fn<TickDeps["analyze"]>>;

beforeEach(() => {
  testDb = createTestDatabase();
  env = {
    DB_PRIVATE: testDb.database,
    DB_DEMO: createTestDatabase().database,
    AI: noAi,
    OWNER_ACCESS_KEY: "a1".repeat(32),
    SESSION_SECRET,
    SCHEDULED_CHECKS: "on",
  };
  check = vi.fn<TickDeps["check"]>().mockResolvedValue("unchanged");
  analyze = vi.fn<TickDeps["analyze"]>().mockResolvedValue("completed");
  deps = { now: () => NOW, check, analyze };
});

const setDue = (pageId: number, minutes: number | null): void => {
  testDb.raw.run("UPDATE monitored_pages SET next_check_at = ? WHERE id = ?", [
    minutes === null ? null : minutesAgo(minutes),
    pageId,
  ]);
};

describe("runScheduledTick", () => {
  it("does nothing unless the setting is on", async () => {
    const { pageId } = seedAnalysis(testDb.raw);
    setDue(pageId, 10);
    for (const value of [undefined, "off", "ON", "true", ""]) {
      env.SCHEDULED_CHECKS = value;
      expect(await runScheduledTick(env, deps)).toEqual({
        action: "disabled",
      });
    }
    expect(check).not.toHaveBeenCalled();
    expect(analyze).not.toHaveBeenCalled();
  });

  it("checks the page that has been due the longest, one per tick", async () => {
    const first = seedAnalysis(testDb.raw);
    const second = seedAnalysis(testDb.raw);
    setDue(first.pageId, 5);
    setDue(second.pageId, 50);

    const result = await runScheduledTick(env, deps);
    expect(result).toEqual({
      action: "check",
      pageId: second.pageId,
      outcome: "unchanged",
    });
    expect(check).toHaveBeenCalledTimes(1);
    expect(check).toHaveBeenCalledWith(testDb.database, second.pageId);
    expect(analyze).not.toHaveBeenCalled();
  });

  it("skips pages that are not due, inactive, or have no schedule", async () => {
    const future = seedAnalysis(testDb.raw);
    const inactivePage = seedAnalysis(testDb.raw);
    const inactiveCompetitor = seedAnalysis(testDb.raw);
    const unscheduled = seedAnalysis(testDb.raw);
    setDue(future.pageId, -30);
    setDue(inactivePage.pageId, 30);
    setDue(inactiveCompetitor.pageId, 30);
    setDue(unscheduled.pageId, null);
    testDb.raw.run("UPDATE monitored_pages SET is_active = 0 WHERE id = ?", [
      inactivePage.pageId,
    ]);
    testDb.raw.run("UPDATE competitors SET is_active = 0 WHERE id = ?", [
      inactiveCompetitor.competitorId,
    ]);
    // Their analyses are still pending, so the tick analyzes instead of checking.
    const result = await runScheduledTick(env, deps);
    expect(result.action).toBe("analysis");
    expect(check).not.toHaveBeenCalled();
  });

  it("analyzes the oldest pending change when no page is due", async () => {
    const first = seedAnalysis(testDb.raw);
    const second = seedAnalysis(testDb.raw);
    testDb.raw.run(
      "UPDATE changes SET analysis_state = 'completed' WHERE id = ?",
      [first.changeId],
    );
    const third = seedAnalysis(testDb.raw);

    const result = await runScheduledTick(env, deps);
    expect(result).toEqual({
      action: "analysis",
      changeId: second.changeId,
      outcome: "completed",
    });
    expect(analyze).toHaveBeenCalledWith(testDb.database, second.changeId);
    expect(third.changeId).toBeGreaterThan(second.changeId);
  });

  it("prefers a due page check over an analysis", async () => {
    const { pageId } = seedAnalysis(testDb.raw);
    setDue(pageId, 1);
    expect((await runScheduledTick(env, deps)).action).toBe("check");
    expect(analyze).not.toHaveBeenCalled();
  });

  it("is idle when nothing is due and nothing is pending", async () => {
    const { changeId } = seedAnalysis(testDb.raw);
    testDb.raw.run(
      "UPDATE changes SET analysis_state = 'completed' WHERE id = ?",
      [changeId],
    );
    expect(await runScheduledTick(env, deps)).toEqual({ action: "idle" });
    expect(check).not.toHaveBeenCalled();
    expect(analyze).not.toHaveBeenCalled();
  });

  it("returns a failure instead of throwing", async () => {
    const { pageId } = seedAnalysis(testDb.raw);
    setDue(pageId, 5);
    check.mockRejectedValueOnce(new Error("D1 went away"));
    expect(await runScheduledTick(env, deps)).toEqual({
      action: "error",
      message: "D1 went away",
    });
  });
});

describe("getScheduleStatus", () => {
  const insertRun = (
    trigger: string,
    status: string,
    startedMinutesAgo: number,
    errorSummary: string | null = null,
  ): void => {
    testDb.raw.run(
      "INSERT INTO monitoring_runs (trigger_type, status, started_at, error_summary) VALUES (?, ?, ?, ?)",
      [trigger, status, minutesAgo(startedMinutesAgo), errorSummary],
    );
  };

  it("counts scheduled runs in the window and finds the ones that never finished", async () => {
    insertRun("scheduled", "succeeded", 30);
    insertRun("scheduled", "succeeded", 60);
    insertRun("scheduled", "failed", 90, "timeout");
    insertRun("scheduled", "failed", 95, "timeout");
    insertRun("scheduled", "failed", 99, "http_error");
    insertRun("scheduled", "running", 1);
    insertRun("scheduled", "running", ABANDONED_AFTER_MINUTES + 5);
    insertRun("manual", "failed", 40, "internal_error");
    insertRun("scheduled", "succeeded", 60 * 24 * 5);

    const status = await getScheduleStatus(testDb.database, env, NOW, 48);
    expect(status.scheduledRuns).toEqual({
      total: 7,
      succeeded: 2,
      partial: 0,
      failed: 3,
      running: 2,
      abandoned: 1,
    });
    expect(status.errorReasons).toEqual([
      { reason: "timeout", count: 2 },
      { reason: "http_error", count: 1 },
    ]);
    expect(status.lastScheduledRunAt).toBe(minutesAgo(1));
    expect(status.enabled).toBe(true);
  });

  it("reports what is waiting and which pages keep failing", async () => {
    const due = seedAnalysis(testDb.raw);
    const later = seedAnalysis(testDb.raw);
    setDue(due.pageId, 10);
    setDue(later.pageId, -600);
    testDb.raw.run(
      "UPDATE monitored_pages SET consecutive_failures = 7 WHERE id = ?",
      [later.pageId],
    );
    testDb.raw.run(
      "UPDATE monitored_pages SET consecutive_failures = 2 WHERE id = ?",
      [due.pageId],
    );

    const status = await getScheduleStatus(testDb.database, env, NOW, 48);
    expect(status.duePages).toBe(1);
    expect(status.pendingAnalyses).toBe(2);
    expect(status.pagesWithRepeatedFailures).toEqual([
      { pageId: later.pageId, consecutiveFailures: 7 },
    ]);
    expect(status.lastScheduledRunAt).toBeNull();

    env.SCHEDULED_CHECKS = undefined;
    expect(
      (await getScheduleStatus(testDb.database, env, NOW, 48)).enabled,
    ).toBe(false);
  });
});

describe("status route", () => {
  let cookie: string;
  beforeEach(async () => {
    cookie = `ml_session=${await createSessionToken(SESSION_SECRET, new Date())}`;
  });

  const get = async (path: string, auth = true) => {
    const response = await app.request(
      `/api/owner${path}`,
      { headers: auth ? { cookie } : {} },
      env,
    );
    return {
      status: response.status,
      json: (await response.json()) as Record<string, unknown>,
    };
  };

  it("requires an owner session", async () => {
    expect((await get("/schedule/status", false)).status).toBe(401);
  });

  it("returns the status, and validates the window", async () => {
    const ok = await get("/schedule/status");
    expect(ok.status).toBe(200);
    expect(ok.json["status"]).toMatchObject({
      enabled: true,
      windowHours: 48,
      scheduledRuns: { total: 0, abandoned: 0 },
    });
    expect(
      (await get("/schedule/status?hours=6")).json["status"],
    ).toMatchObject({ windowHours: 6 });
    for (const bad of ["0", "169", "abc", "1.5", "-3"])
      expect((await get(`/schedule/status?hours=${bad}`)).status).toBe(400);
  });
});

describe("cron entry", () => {
  it("logs one line per tick with the action and no content", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const controller = {} as unknown as ScheduledController;

      env.SCHEDULED_CHECKS = undefined;
      await worker.scheduled?.(controller, env);
      const { changeId } = seedAnalysis(testDb.raw);
      testDb.raw.run(
        "UPDATE changes SET analysis_state = 'completed' WHERE id = ?",
        [changeId],
      );
      env.SCHEDULED_CHECKS = "on";
      await worker.scheduled?.(controller, env);

      expect(log.mock.calls.map((call) => JSON.parse(String(call[0])))).toEqual(
        [
          { event: "scheduled_tick", action: "disabled" },
          { event: "scheduled_tick", action: "idle" },
        ],
      );
    } finally {
      log.mockRestore();
    }
  });
});

// FILE: api/src/monitoring.ts
// Runs one page check: backoff bookkeeping, daily domain limit, fetch, extraction, change confirmation, and storage.
import { compareSnapshots } from "./change-detection";
import type { CollectResult } from "./collection";
import {
  confirmChange,
  createRun,
  finishRun,
  getPageToCheck,
  getSnapshotContent,
  listRecentSnapshots,
  markAttempt,
  postponePage,
  recordFailure,
  recordNewSnapshot,
  recordObservation,
  snapshotHasHistory,
  type Observation,
  type RunTrigger,
  type SnapshotInput,
} from "./monitoring-store";
import { extractPage } from "./page-extraction";
import { readCounter, utcDay } from "./usage-limits";

export const MAX_DOMAIN_FETCHES_PER_DAY = 100;
// A new version of a page is confirmed by seeing it again; this is how soon the page is looked at again.
export const CONFIRMATION_DELAY_MINUTES = 30;
// How many stored versions are compared against, so a page that alternates between versions is recognized.
export const RECENT_SNAPSHOTS_CONSIDERED = 8;
const BASE_BACKOFF_MINUTES = 15;
const MAX_BACKOFF_MINUTES = 24 * 60;

export interface CheckDeps {
  collect: (url: string) => Promise<CollectResult>;
  now: () => Date;
}

export type CheckOutcome =
  | "first_snapshot"
  | "unchanged"
  | "pending_change"
  | "known_variant"
  | "reverted"
  | "confirmed_change"
  | "failed";

export interface CheckResult {
  outcome: CheckOutcome;
  snapshotId: number | null;
  changeId: number | null;
  significant: boolean | null;
  score: number | null;
  reason: string | null;
  httpStatus: number | null;
  bytesRead: number | null;
  truncated: boolean | null;
  extractedFrom: string | null;
}

// 15 minutes after the first failure, doubling each time, up to one day.
export function backoffMinutes(consecutiveFailures: number): number {
  const exponent = Math.max(0, Math.min(consecutiveFailures - 1, 10));
  return Math.min(BASE_BACKOFF_MINUTES * 2 ** exponent, MAX_BACKOFF_MINUTES);
}

const addMinutes = (date: Date, minutes: number): string =>
  new Date(date.getTime() + minutes * 60_000).toISOString();

function startOfNextUtcDay(date: Date): string {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1),
  ).toISOString();
}

const failed = (
  reason: string,
  httpStatus: number | null = null,
): CheckResult => ({
  outcome: "failed",
  snapshotId: null,
  changeId: null,
  significant: null,
  score: null,
  reason,
  httpStatus,
  bytesRead: null,
  truncated: null,
  extractedFrom: null,
});

// Returns null when the page does not exist. Failures are recorded on the page and returned, not thrown.
//
// Change confirmation: a page keeps a confirmed version (baseline). Content that differs from it becomes a pending
// candidate. Seeing the same candidate on the next check confirms it and records a change; seeing the baseline again
// drops it (a flip-flopping page); a version seen before is reused instead of stored twice.
export async function checkMonitoredPage(
  db: D1Database,
  pageId: number,
  trigger: RunTrigger,
  deps: CheckDeps,
): Promise<CheckResult | null> {
  const page = await getPageToCheck(db, pageId);
  if (!page) return null;

  const started = deps.now();
  const now = started.toISOString();
  const day = utcDay(started);
  const domainScope = `domain:${new URL(page.url).hostname}`;

  if (
    (await readCounter(db, day, domainScope, "fetches")) >=
    MAX_DOMAIN_FETCHES_PER_DAY
  ) {
    await postponePage(db, {
      pageId,
      reason: "domain_limit",
      nextCheckAt: startOfNextUtcDay(started),
      now,
    });
    return failed("domain_limit");
  }

  const runId = await createRun(db, trigger, now);
  await markAttempt(db, {
    pageId,
    domainScope,
    day,
    nextCheckAt: addMinutes(
      started,
      backoffMinutes(page.consecutiveFailures + 1),
    ),
    now,
  });

  const finish = (
    status: "succeeded" | "failed",
    snapshotsCreated: number,
    changesFound: number,
    errorSummary: string | null,
  ) =>
    finishRun(db, runId, {
      status,
      snapshotsCreated,
      changesFound,
      errorSummary,
      finishedAt: deps.now().toISOString(),
    });

  try {
    const collected = await deps.collect(page.url);
    if (!collected.ok) {
      await recordFailure(db, {
        pageId,
        reason: collected.reason,
        httpStatus: collected.status ?? null,
        now,
      });
      await finish("failed", 0, 0, collected.reason);
      return failed(collected.reason, collected.status ?? null);
    }

    const { page: fetched } = collected;
    const extraction = await extractPage(fetched.html, fetched.finalUrl);
    if (!extraction.ok) {
      await recordFailure(db, {
        pageId,
        reason: extraction.reason,
        httpStatus: fetched.status,
        now,
      });
      await finish("failed", 0, 0, extraction.reason);
      return failed(extraction.reason, fetched.status);
    }

    const content = extraction.page;
    const intervalMinutes = page.checkIntervalHours * 60;
    // "Truncated" means some of the page was not analyzed: cut at the download limit or at the analysis window.
    const truncated = fetched.truncated || content.regionTruncated;
    const summary = {
      httpStatus: fetched.status,
      bytesRead: fetched.bytesRead,
      truncated,
      extractedFrom: content.regionSource,
      reason: null,
    };
    const observation = (minutes: number): Observation => ({
      pageId,
      httpStatus: fetched.status,
      contentHash: content.contentHash,
      canonicalUrl: content.canonicalUrl,
      now,
      nextCheckAt: addMinutes(started, minutes),
    });
    const snapshotInput = (): SnapshotInput => ({
      pageId,
      runId,
      contentHash: content.contentHash,
      finalUrl: fetched.finalUrl,
      canonicalUrl: content.canonicalUrl,
      title: content.title,
      metaDescription: content.metaDescription,
      headings: content.headings,
      links: content.links,
      mainText: content.paragraphs.join("\n"),
      httpStatus: fetched.status,
      htmlBytes: fetched.bytesRead,
      truncated,
      fetchedAt: now,
    });
    const noChange = {
      changeId: null,
      significant: null,
      score: null,
      ...summary,
    };

    if (page.baselineSnapshotId === null) {
      const snapshotId = await recordNewSnapshot(
        db,
        snapshotInput(),
        observation(intervalMinutes),
        "baseline",
      );
      await finish("succeeded", 1, 0, null);
      return { outcome: "first_snapshot", snapshotId, ...noChange };
    }

    const recent = await listRecentSnapshots(
      db,
      pageId,
      RECENT_SNAPSHOTS_CONSIDERED,
    );
    const match = recent.find(
      (snapshot) => snapshot.contentHash === content.contentHash,
    );

    if (match && match.id === page.baselineSnapshotId) {
      await recordObservation(db, observation(intervalMinutes), null);
      await finish("succeeded", 0, 0, null);
      return {
        outcome: page.pendingSnapshotId === null ? "unchanged" : "reverted",
        snapshotId: match.id,
        ...noChange,
      };
    }

    if (match && match.id === page.pendingSnapshotId) {
      const [before, after] = await Promise.all([
        getSnapshotContent(db, page.baselineSnapshotId),
        getSnapshotContent(db, match.id),
      ]);
      if (!before || !after)
        throw new Error("A stored snapshot needed for comparison is missing.");
      const assessment = compareSnapshots(before, after);
      // A page that returns to a version it showed before is flip-flopping between variants, not changing: the change
      // is kept for the record but is not sent to analysis.
      const revisit = await snapshotHasHistory(db, pageId, match.id);
      const significant = assessment.significant && !revisit;
      const types = revisit
        ? [...assessment.types, "revisit"]
        : assessment.types;
      const changeId = await confirmChange(
        db,
        {
          pageId,
          fromSnapshotId: page.baselineSnapshotId,
          toSnapshotId: match.id,
          changeType: types.join(",") || "reordered",
          diffJson: JSON.stringify(assessment.diff),
          score: assessment.score,
          analysisState: significant ? "pending" : "skipped",
          detectedAt: now,
        },
        observation(intervalMinutes),
      );
      await finish("succeeded", 0, 1, null);
      return {
        outcome: "confirmed_change",
        snapshotId: match.id,
        changeId,
        significant,
        score: assessment.score,
        ...summary,
      };
    }

    const soon = Math.min(intervalMinutes, CONFIRMATION_DELAY_MINUTES);
    if (match) {
      await recordObservation(db, observation(soon), match.id);
      await finish("succeeded", 0, 0, null);
      return { outcome: "known_variant", snapshotId: match.id, ...noChange };
    }
    const snapshotId = await recordNewSnapshot(
      db,
      snapshotInput(),
      observation(soon),
      "pending",
    );
    await finish("succeeded", 1, 0, null);
    return { outcome: "pending_change", snapshotId, ...noChange };
  } catch (error) {
    // The attempt was already counted and the page backed off, so an unexpected error needs no further state change.
    console.error(
      "Page check failed unexpectedly:",
      error instanceof Error ? error.message : "unknown error",
    );
    await finish("failed", 0, 0, "internal_error").catch(() => undefined);
    return failed("internal_error");
  }
}

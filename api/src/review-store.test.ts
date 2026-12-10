// FILE: api/src/review-store.test.ts
// Tests for review data: append-only history, annotations, database-level rules, queue filters, and re-analysis safety.
import { beforeEach, describe, expect, it } from "vitest";
import { saveAnalysis } from "./analysis-store";
import {
  countReviewStates,
  countReviewedFindings,
  getReviewState,
  listReviewHistory,
  listReviewQueue,
  recordReview,
} from "./review-store";
import {
  createTestDatabase,
  seedAnalysis,
  type TestDatabase,
} from "./test-database";

const NOW = "2026-12-05T10:00:00.000Z";

let testDb: TestDatabase;
let db: D1Database;

beforeEach(() => {
  testDb = createTestDatabase();
  db = testDb.database;
});

const rowCount = (table: string): number =>
  Number(testDb.raw.exec(`SELECT COUNT(*) FROM ${table}`)[0]?.values[0]?.[0]);

// A re-analysis as the application stores it: a new analysis row for the same change.
async function reanalyze(changeId: number, title: string): Promise<number> {
  return saveAnalysis(db, {
    changeId,
    status: "succeeded",
    model: "test-model",
    promptVersion: "analysis-v1",
    title,
    category: "pricing",
    priority: "medium",
    confidence: 0.7,
    outputJson: JSON.stringify({ finding: { significant: true } }),
    error: null,
    tokensIn: 100,
    tokensOut: 50,
    neuronsEstimate: 10,
    createdAt: NOW,
    changeState: "completed",
  });
}

describe("recording reviews", () => {
  it("treats an analysis without actions as pending", async () => {
    const { analysisId } = seedAnalysis(testDb.raw);
    expect(await getReviewState(db, analysisId)).toBe("pending");
    expect(await listReviewHistory(db, analysisId)).toEqual({
      currentState: "pending",
      actions: [],
    });
  });

  it("appends actions and keeps the whole history in order", async () => {
    const { analysisId } = seedAnalysis(testDb.raw);
    await recordReview(
      db,
      analysisId,
      { state: "needs_review", note: "Check the pricing table" },
      NOW,
    );
    await recordReview(db, analysisId, { state: "approved", note: "" }, NOW);
    await recordReview(
      db,
      analysisId,
      { state: "rejected", note: "Wrong reading of the page" },
      NOW,
    );

    const history = await listReviewHistory(db, analysisId);
    expect(history?.currentState).toBe("rejected");
    expect(history?.actions.map((action) => action.state)).toEqual([
      "needs_review",
      "approved",
      "rejected",
    ]);
    expect(history?.actions[0]?.note).toBe("Check the pricing table");
    expect(rowCount("review_actions")).toBe(3);
  });

  it("allows reopening a decision by returning to pending", async () => {
    const { analysisId } = seedAnalysis(testDb.raw);
    await recordReview(db, analysisId, { state: "approved", note: "" }, NOW);
    const reopened = await recordReview(
      db,
      analysisId,
      { state: "pending", note: "" },
      NOW,
    );
    expect(reopened.status).toBe("recorded");
    expect(await getReviewState(db, analysisId)).toBe("pending");
    expect(rowCount("review_actions")).toBe(2);
  });

  it("refuses to repeat the current state without a note", async () => {
    const { analysisId } = seedAnalysis(testDb.raw);
    await recordReview(db, analysisId, { state: "approved", note: "" }, NOW);
    expect(
      await recordReview(db, analysisId, { state: "approved", note: "" }, NOW),
    ).toEqual({
      status: "unchanged",
      state: "approved",
    });
    expect(rowCount("review_actions")).toBe(1);
    // Pending is the starting state, so approving nothing new is also a repeat.
    const other = seedAnalysis(testDb.raw);
    expect(
      (
        await recordReview(
          db,
          other.analysisId,
          { state: "pending", note: "" },
          NOW,
        )
      ).status,
    ).toBe("unchanged");
  });

  it("records a note on the current state as an annotation", async () => {
    const { analysisId } = seedAnalysis(testDb.raw);
    await recordReview(db, analysisId, { state: "approved", note: "" }, NOW);
    const annotation = await recordReview(
      db,
      analysisId,
      { state: "approved", note: "Confirmed with sales" },
      NOW,
    );
    expect(annotation.status).toBe("recorded");
    const history = await listReviewHistory(db, analysisId);
    expect(history?.currentState).toBe("approved");
    expect(history?.actions).toHaveLength(2);
    expect(history?.actions[1]?.note).toBe("Confirmed with sales");
  });

  it("reports unknown analyses and analyses that cannot be reviewed", async () => {
    expect(
      (await recordReview(db, 999, { state: "approved", note: "" }, NOW))
        .status,
    ).toBe("not_found");
    expect(await listReviewHistory(db, 999)).toBeNull();

    const failed = seedAnalysis(testDb.raw, { status: "failed" });
    const invalid = seedAnalysis(testDb.raw, { status: "invalid_output" });
    expect(
      await recordReview(
        db,
        failed.analysisId,
        { state: "approved", note: "" },
        NOW,
      ),
    ).toEqual({
      status: "not_reviewable",
      analysisStatus: "failed",
    });
    expect(
      (
        await recordReview(
          db,
          invalid.analysisId,
          { state: "approved", note: "" },
          NOW,
        )
      ).status,
    ).toBe("not_reviewable");
    expect(rowCount("review_actions")).toBe(0);
  });
});

describe("rules enforced by the database", () => {
  it("rejects a rejection without a reason", async () => {
    const { analysisId } = seedAnalysis(testDb.raw);
    await expect(
      recordReview(db, analysisId, { state: "rejected", note: "no" }, NOW),
    ).rejects.toThrow(/needs a reason/);
    await expect(
      recordReview(db, analysisId, { state: "rejected", note: "    " }, NOW),
    ).rejects.toThrow(/needs a reason/);
    expect(
      (
        await recordReview(
          db,
          analysisId,
          { state: "rejected", note: "Not accurate" },
          NOW,
        )
      ).status,
    ).toBe("recorded");
  });

  it("refuses review rows for analyses that did not succeed, even with direct SQL", () => {
    const { analysisId } = seedAnalysis(testDb.raw, { status: "failed" });
    expect(() =>
      testDb.raw.run(
        "INSERT INTO review_actions (analysis_id, state) VALUES (?, 'approved')",
        [analysisId],
      ),
    ).toThrow(/only succeeded analyses can be reviewed/);
  });

  it("keeps review actions and analyses immutable", async () => {
    const { analysisId } = seedAnalysis(testDb.raw);
    await recordReview(
      db,
      analysisId,
      { state: "approved", note: "Looks right" },
      NOW,
    );
    expect(() =>
      testDb.raw.run("UPDATE review_actions SET state = 'rejected'"),
    ).toThrow(/append-only/);
    expect(() =>
      testDb.raw.run("UPDATE ai_analyses SET title = 'Changed'"),
    ).toThrow(/immutable/);
  });
});

describe("re-analysis", () => {
  it("never changes or replaces an earlier human decision", async () => {
    const first = seedAnalysis(testDb.raw);
    await recordReview(
      db,
      first.analysisId,
      { state: "approved", note: "Matches the pricing page" },
      NOW,
    );
    const before = await listReviewHistory(db, first.analysisId);

    const secondId = await reanalyze(
      first.changeId,
      "Pricing page changed (again)",
    );

    expect(secondId).not.toBe(first.analysisId);
    expect(await getReviewState(db, first.analysisId)).toBe("approved");
    expect(await listReviewHistory(db, first.analysisId)).toEqual(before);
    expect(await getReviewState(db, secondId)).toBe("pending");
    expect(await listReviewHistory(db, secondId)).toEqual({
      currentState: "pending",
      actions: [],
    });
  });

  it("hides an unreviewed older analysis from the queue but keeps a reviewed one", async () => {
    const first = seedAnalysis(testDb.raw);
    const unreviewedOld = first.analysisId;
    const second = await reanalyze(first.changeId, "Second run");
    expect(
      (await listReviewQueue(db, {})).items.map((item) => item.analysisId),
    ).toEqual([second]);
    const all = await listReviewQueue(db, { includeSuperseded: true });
    expect(all.items.map((item) => item.analysisId)).toEqual([
      second,
      unreviewedOld,
    ]);
    expect(
      all.items.find((item) => item.analysisId === unreviewedOld)?.superseded,
    ).toBe(true);

    await recordReview(db, unreviewedOld, { state: "approved", note: "" }, NOW);
    const afterReview = await listReviewQueue(db, {});
    expect(afterReview.items.map((item) => item.analysisId)).toEqual([
      second,
      unreviewedOld,
    ]);
    expect(afterReview.items[1]).toMatchObject({
      superseded: true,
      reviewState: "approved",
    });
  });
});

describe("review queue", () => {
  it("lists only succeeded, significant analyses by default and shows the current state", async () => {
    const approved = seedAnalysis(testDb.raw);
    const pending = seedAnalysis(testDb.raw);
    seedAnalysis(testDb.raw, { significant: false });
    seedAnalysis(testDb.raw, { status: "failed" });
    await recordReview(
      db,
      approved.analysisId,
      { state: "approved", note: "Good" },
      NOW,
    );

    const queue = await listReviewQueue(db, {});
    expect(
      queue.items.map((item) => [item.analysisId, item.reviewState]),
    ).toEqual([
      [pending.analysisId, "pending"],
      [approved.analysisId, "approved"],
    ]);
    expect(queue.items[1]).toMatchObject({
      reviewNote: "Good",
      reviewedAt: NOW,
      significant: true,
      superseded: false,
      title: "Pricing page changed",
    });
    expect(queue.nextCursor).toBeNull();
  });

  it("includes findings judged not significant on request", async () => {
    const minor = seedAnalysis(testDb.raw, { significant: false });
    const queue = await listReviewQueue(db, { includeMinor: true });
    expect(queue.items).toHaveLength(1);
    expect(queue.items[0]).toMatchObject({
      analysisId: minor.analysisId,
      significant: false,
    });
  });

  it("keeps findings visible when the stored output has no finding block", async () => {
    const odd = seedAnalysis(testDb.raw, { output: {} });
    const queue = await listReviewQueue(db, {});
    expect(queue.items.map((item) => item.analysisId)).toEqual([
      odd.analysisId,
    ]);
    expect(queue.items[0]?.significant).toBe(true);
  });

  it("filters by state, priority, category, competitor, and page", async () => {
    const a = seedAnalysis(testDb.raw, {
      priority: "high",
      category: "pricing",
    });
    const b = seedAnalysis(testDb.raw, {
      priority: "low",
      category: "product",
    });
    await recordReview(
      db,
      a.analysisId,
      { state: "needs_review", note: "" },
      NOW,
    );

    const ids = async (filter: Parameters<typeof listReviewQueue>[1]) =>
      (await listReviewQueue(db, filter)).items.map((item) => item.analysisId);
    expect(await ids({ state: "needs_review" })).toEqual([a.analysisId]);
    expect(await ids({ state: "pending" })).toEqual([b.analysisId]);
    expect(await ids({ state: "approved" })).toEqual([]);
    expect(await ids({ priority: "high" })).toEqual([a.analysisId]);
    expect(await ids({ category: "product" })).toEqual([b.analysisId]);
    expect(await ids({ competitorId: b.competitorId })).toEqual([b.analysisId]);
    expect(await ids({ pageId: a.pageId })).toEqual([a.analysisId]);
    expect(
      await ids({ competitorId: a.competitorId, category: "product" }),
    ).toEqual([]);
  });

  it("pages through results with a cursor", async () => {
    const ids = [1, 2, 3].map(() => seedAnalysis(testDb.raw).analysisId);
    const first = await listReviewQueue(db, { limit: 2 });
    expect(first.items.map((item) => item.analysisId)).toEqual([
      ids[2],
      ids[1],
    ]);
    expect(first.nextCursor).toBe(ids[1]);
    const second = await listReviewQueue(db, {
      limit: 2,
      before: first.nextCursor ?? 0,
    });
    expect(second.items.map((item) => item.analysisId)).toEqual([ids[0]]);
    expect(second.nextCursor).toBeNull();
  });

  it("counts analyses per review state with the queue's visibility rules", async () => {
    const a = seedAnalysis(testDb.raw);
    const b = seedAnalysis(testDb.raw);
    seedAnalysis(testDb.raw);
    seedAnalysis(testDb.raw, { significant: false });
    await recordReview(db, a.analysisId, { state: "approved", note: "" }, NOW);
    await recordReview(
      db,
      b.analysisId,
      { state: "rejected", note: "Not a real change" },
      NOW,
    );

    expect(await countReviewStates(db)).toEqual({
      pending: 1,
      approved: 1,
      rejected: 1,
      needs_review: 0,
    });
    expect(await countReviewStates(db, { includeMinor: true })).toEqual({
      pending: 2,
      approved: 1,
      rejected: 1,
      needs_review: 0,
    });
  });
});

describe("reviewed findings count", () => {
  it("counts analyses with at least one review action under a page or competitor", async () => {
    const a = seedAnalysis(testDb.raw);
    const reanalysis = await reanalyze(a.changeId, "Second run");
    const other = seedAnalysis(testDb.raw);
    // Two actions on one analysis count once; an unreviewed analysis does not count.
    await recordReview(
      db,
      a.analysisId,
      { state: "needs_review", note: "" },
      NOW,
    );
    await recordReview(db, a.analysisId, { state: "approved", note: "" }, NOW);

    expect(await countReviewedFindings(db, { pageId: a.pageId })).toBe(1);
    expect(
      await countReviewedFindings(db, { competitorId: a.competitorId }),
    ).toBe(1);
    expect(await countReviewedFindings(db, { pageId: other.pageId })).toBe(0);

    await recordReview(
      db,
      reanalysis,
      { state: "rejected", note: "Wrong reading" },
      NOW,
    );
    expect(await countReviewedFindings(db, { pageId: a.pageId })).toBe(2);
    expect(await countReviewedFindings(db, { pageId: 999 })).toBe(0);
  });
});

// FILE: api/src/previous-findings.test.ts
// Tests for the review context given to the analysis model: states, owner notes, and the prompt guidance.
import { beforeEach, describe, expect, it } from "vitest";
import { listRecentFindings, type RecentFinding } from "./analysis-store";
import {
  REVIEW_STATE_GUIDANCE,
  formatPreviousFindings,
} from "./previous-findings";
import { recordReview } from "./review-store";
import {
  createTestDatabase,
  seedAnalysis,
  type TestDatabase,
} from "./test-database";

const NOW = "2026-12-07T10:00:00.000Z";

let testDb: TestDatabase;
let db: D1Database;

beforeEach(() => {
  testDb = createTestDatabase();
  db = testDb.database;
});

function finding(overrides: Partial<RecentFinding> = {}): RecentFinding {
  return {
    id: 1,
    changeId: 1,
    status: "succeeded",
    title: "Pricing page changed",
    category: "pricing",
    priority: "high",
    confidence: 0.8,
    model: "test-model",
    promptVersion: "analysis-v2",
    reviewState: "pending",
    reviewNote: null,
    createdAt: NOW,
    ...overrides,
  };
}

describe("recent findings with their review", () => {
  it("returns the review state and the newest note of each finding", async () => {
    const first = seedAnalysis(testDb.raw, { title: "First" });
    const second = seedAnalysis(testDb.raw, {
      changeId: first.changeId,
      title: "Second",
    });
    const third = seedAnalysis(testDb.raw, {
      changeId: first.changeId,
      title: "Third",
    });
    await recordReview(
      db,
      first.analysisId,
      { state: "rejected", note: "The price did not change" },
      NOW,
    );
    await recordReview(
      db,
      second.analysisId,
      { state: "approved", note: "" },
      NOW,
    );

    const findings = await listRecentFindings(db, first.pageId, 5);
    expect(
      findings.map((item) => [item.title, item.reviewState, item.reviewNote]),
    ).toEqual([
      ["Third", "pending", null],
      ["Second", "approved", null],
      ["First", "rejected", "The price did not change"],
    ]);
    expect(third.analysisId).toBeGreaterThan(second.analysisId);
  });

  it("does not keep a reason that a later action replaced", async () => {
    const { analysisId, pageId } = seedAnalysis(testDb.raw);
    await recordReview(
      db,
      analysisId,
      { state: "rejected", note: "Misread the table" },
      NOW,
    );
    await recordReview(db, analysisId, { state: "pending", note: "" }, NOW);
    const [reopened] = await listRecentFindings(db, pageId, 1);
    expect(reopened).toMatchObject({
      reviewState: "pending",
      reviewNote: null,
    });

    await recordReview(
      db,
      analysisId,
      { state: "pending", note: "Look again next week" },
      NOW,
    );
    const [annotated] = await listRecentFindings(db, pageId, 1);
    expect(annotated?.reviewNote).toBe("Look again next week");
  });

  it("limits the list and leaves out analyses that did not succeed", async () => {
    const { changeId, pageId } = seedAnalysis(testDb.raw);
    seedAnalysis(testDb.raw, { changeId, status: "failed" });
    seedAnalysis(testDb.raw, { changeId });
    expect(await listRecentFindings(db, pageId, 5)).toHaveLength(2);
    expect(await listRecentFindings(db, pageId, 1)).toHaveLength(1);
  });
});

describe("formatPreviousFindings", () => {
  it("passes the review state and a note to the model", () => {
    const result = formatPreviousFindings([
      finding({ reviewState: "rejected", reviewNote: "Not a real change" }),
      finding({ reviewState: "approved" }),
    ]);
    expect(result.findings[0]).toMatchObject({
      review_state: "rejected",
      review_note: "Not a real change",
    });
    expect(result.findings[1]).toMatchObject({ review_state: "approved" });
  });

  it("leaves the note key out when there is no note", () => {
    const [only] = formatPreviousFindings([finding()]).findings;
    expect(only).not.toHaveProperty("review_note");
  });

  it("collapses whitespace and shortens long notes", () => {
    const long = `Line one\n\n   line two ${"x".repeat(400)}`;
    const [only] = formatPreviousFindings([
      finding({ reviewNote: long }),
    ]).findings;
    const note = (only as { review_note: string }).review_note;
    expect(note.startsWith("Line one line two ")).toBe(true);
    expect(note.length).toBeLessThanOrEqual(200);
    expect(note.endsWith("…")).toBe(true);
  });
});

describe("review state guidance for the prompt", () => {
  it("explains every state and warns against repeating rejected claims", () => {
    for (const word of [
      "approved",
      "rejected",
      "pending",
      "needs_review",
      "review_note",
      "new evidence",
    ])
      expect(REVIEW_STATE_GUIDANCE).toContain(word);
  });

  it("stays short, because it is sent with every model call", () => {
    expect(REVIEW_STATE_GUIDANCE.length).toBeLessThan(400);
  });
});

// FILE: api/src/monitoring-store.test.ts
// Tests for how stored changes are summarized, in particular the significance flag.
import { beforeEach, describe, expect, it } from "vitest";
import { getChange, listChanges } from "./monitoring-store";
import {
  createTestDatabase,
  seedAnalysis,
  type TestDatabase,
} from "./test-database";

let testDb: TestDatabase;
let db: D1Database;

beforeEach(() => {
  testDb = createTestDatabase();
  db = testDb.database;
});

describe("change significance", () => {
  it("is judged from the stored score, whatever the analysis state", async () => {
    const major = seedAnalysis(testDb.raw, {
      score: 0.6,
      changeState: "completed",
    });
    // A minor change that was analyzed by hand ends up "completed" but stays minor.
    const minor = seedAnalysis(testDb.raw, {
      score: 0.1,
      changeState: "completed",
    });
    const failed = seedAnalysis(testDb.raw, {
      score: 0.1,
      changeState: "failed",
    });
    const skipped = seedAnalysis(testDb.raw, {
      score: 0.6,
      changeState: "skipped",
    });

    expect((await getChange(db, major.changeId))?.significant).toBe(true);
    expect((await getChange(db, minor.changeId))?.significant).toBe(false);
    expect((await getChange(db, failed.changeId))?.significant).toBe(false);
    // Skipped for another reason than a low score (for example a revisit) is covered below; a high score counts.
    expect((await getChange(db, skipped.changeId))?.significant).toBe(true);
  });

  it("treats the threshold itself as significant", async () => {
    const edge = seedAnalysis(testDb.raw, { score: 0.25 });
    const below = seedAnalysis(testDb.raw, { score: 0.249 });
    expect((await getChange(db, edge.changeId))?.significant).toBe(true);
    expect((await getChange(db, below.changeId))?.significant).toBe(false);
  });

  it("never counts a revisit as significant", async () => {
    const revisit = seedAnalysis(testDb.raw, {
      score: 0.9,
      changeType: "text,revisit",
      changeState: "skipped",
    });
    const change = await getChange(db, revisit.changeId);
    expect(change?.significant).toBe(false);
    expect(change?.types).toEqual(["text", "revisit"]);
  });

  it("applies the same rule to a page's change list", async () => {
    const first = seedAnalysis(testDb.raw, { score: 0.6 });
    const changes = await listChanges(db, first.pageId);
    expect(changes.map((change) => change.significant)).toEqual([true]);
  });
});

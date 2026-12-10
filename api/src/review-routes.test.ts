// FILE: api/src/review-routes.test.ts
// Tests for the owner review API: access, validation, review actions with history, queue filters, and counts.
import { beforeEach, describe, expect, it } from "vitest";
import { app } from "./api-routes";
import { createSessionToken } from "./owner-auth";
import type { ReviewAction, ReviewQueueItem } from "./review-store";
import {
  createTestDatabase,
  noAi,
  seedAnalysis,
  type TestDatabase,
} from "./test-database";

const SESSION_SECRET = "b2".repeat(32);

interface ApiBody {
  error?: string;
  state?: string;
  analysisStatus?: string;
  issues?: { path: string; message: string }[];
  review?: ReviewAction;
  reviewState?: string;
  reviews?: ReviewAction[];
  analyses?: ReviewQueueItem[];
  nextCursor?: number | null;
  counts?: Record<string, number>;
}

let testDb: TestDatabase;
let env: Env;
let cookie: string;

beforeEach(async () => {
  testDb = createTestDatabase();
  env = {
    DB_PRIVATE: testDb.database,
    DB_DEMO: createTestDatabase().database,
    AI: noAi,
    OWNER_ACCESS_KEY: "a1".repeat(32),
    SESSION_SECRET,
  };
  cookie = `ml_session=${await createSessionToken(SESSION_SECRET, new Date())}`;
});

async function call(
  method: string,
  path: string,
  body?: unknown,
  options: { auth?: boolean; contentType?: string; origin?: string } = {},
) {
  const headers: Record<string, string> = {};
  if (options.auth !== false) headers["cookie"] = cookie;
  if (options.origin !== undefined) headers["origin"] = options.origin;
  if (body !== undefined)
    headers["content-type"] = options.contentType ?? "application/json";
  const response = await app.request(
    `/api/owner${path}`,
    {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env,
  );
  const text = await response.text();
  return {
    status: response.status,
    json: (text ? JSON.parse(text) : {}) as ApiBody,
  };
}

const rowCount = (table: string): number =>
  Number(testDb.raw.exec(`SELECT COUNT(*) FROM ${table}`)[0]?.values[0]?.[0]);

describe("access and request checks", () => {
  it("requires an owner session for every review route", async () => {
    const { analysisId } = seedAnalysis(testDb.raw);
    const anonymous = { auth: false };
    expect((await call("GET", "/analyses", undefined, anonymous)).status).toBe(
      401,
    );
    expect(
      (await call("GET", "/review/summary", undefined, anonymous)).status,
    ).toBe(401);
    expect(
      (
        await call(
          "GET",
          `/analyses/${analysisId}/reviews`,
          undefined,
          anonymous,
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await call(
          "POST",
          `/analyses/${analysisId}/review`,
          { state: "approved" },
          anonymous,
        )
      ).status,
    ).toBe(401);
    expect(rowCount("review_actions")).toBe(0);
  });

  it("rejects request bodies that are not JSON", async () => {
    const { analysisId } = seedAnalysis(testDb.raw);
    const result = await call(
      "POST",
      `/analyses/${analysisId}/review`,
      { state: "approved" },
      { contentType: "text/plain" },
    );
    expect(result.status).toBe(415);
    expect(rowCount("review_actions")).toBe(0);
  });

  it("refuses writes that name a different origin and accepts the same origin", async () => {
    const { analysisId } = seedAnalysis(testDb.raw);
    const path = `/analyses/${analysisId}/review`;
    const foreign = await call(
      "POST",
      path,
      { state: "approved" },
      { origin: "https://evil.example" },
    );
    expect(foreign.status).toBe(403);
    expect(foreign.json.error).toBe("cross_origin_request");
    expect(rowCount("review_actions")).toBe(0);

    const same = await call(
      "POST",
      path,
      { state: "approved" },
      { origin: "http://localhost" },
    );
    expect(same.status).toBe(201);
    expect(rowCount("review_actions")).toBe(1);
  });
});

describe("recording a review", () => {
  it("records an approval and shows it in the history and the queue", async () => {
    const { analysisId } = seedAnalysis(testDb.raw);
    const result = await call("POST", `/analyses/${analysisId}/review`, {
      state: "approved",
      note: "  Checked the page  ",
    });
    expect(result.status).toBe(201);
    expect(result.json.reviewState).toBe("approved");
    expect(result.json.review).toMatchObject({
      analysisId,
      state: "approved",
      note: "Checked the page",
    });

    const history = await call("GET", `/analyses/${analysisId}/reviews`);
    expect(history.status).toBe(200);
    expect(history.json.reviewState).toBe("approved");
    expect(history.json.reviews).toHaveLength(1);

    const queue = await call("GET", "/analyses?state=approved");
    expect(queue.json.analyses).toHaveLength(1);
    expect(queue.json.analyses?.[0]).toMatchObject({
      analysisId,
      reviewState: "approved",
      reviewNote: "Checked the page",
    });
  });

  it("keeps every action when the decision changes", async () => {
    const { analysisId } = seedAnalysis(testDb.raw);
    const path = `/analyses/${analysisId}/review`;
    await call("POST", path, {
      state: "needs_review",
      note: "Verify the price",
    });
    await call("POST", path, {
      state: "rejected",
      note: "The price did not change",
    });
    await call("POST", path, { state: "pending" });
    const history = await call("GET", `/analyses/${analysisId}/reviews`);
    expect(history.json.reviews?.map((action) => action.state)).toEqual([
      "needs_review",
      "rejected",
      "pending",
    ]);
    expect(history.json.reviewState).toBe("pending");
  });

  it("requires a reason for a rejection", async () => {
    const { analysisId } = seedAnalysis(testDb.raw);
    const result = await call("POST", `/analyses/${analysisId}/review`, {
      state: "rejected",
    });
    expect(result.status).toBe(400);
    expect(result.json.error).toBe("invalid_request");
    expect(result.json.issues?.[0]?.path).toBe("note");
    expect(rowCount("review_actions")).toBe(0);
  });

  it("validates the request body and the identifier", async () => {
    const { analysisId } = seedAnalysis(testDb.raw);
    const path = `/analyses/${analysisId}/review`;
    expect((await call("POST", path, { state: "maybe" })).status).toBe(400);
    expect(
      (await call("POST", path, { state: "approved", extra: true })).status,
    ).toBe(400);
    expect(
      (await call("POST", path, { state: "approved", note: "x".repeat(5001) }))
        .status,
    ).toBe(400);
    expect(
      (await call("POST", "/analyses/abc/review", { state: "approved" }))
        .status,
    ).toBe(400);
    expect(
      (await call("POST", "/analyses/0/review", { state: "approved" })).status,
    ).toBe(400);
    expect((await call("GET", "/analyses/abc/reviews")).status).toBe(400);
    expect(rowCount("review_actions")).toBe(0);
  });

  it("answers 404, 409 not_reviewable, and 409 no_change", async () => {
    expect(
      (await call("POST", "/analyses/999/review", { state: "approved" }))
        .status,
    ).toBe(404);
    expect((await call("GET", "/analyses/999/reviews")).status).toBe(404);

    const failed = seedAnalysis(testDb.raw, { status: "failed" });
    const notReviewable = await call(
      "POST",
      `/analyses/${failed.analysisId}/review`,
      { state: "approved" },
    );
    expect(notReviewable.status).toBe(409);
    expect(notReviewable.json).toMatchObject({
      error: "not_reviewable",
      analysisStatus: "failed",
    });

    const { analysisId } = seedAnalysis(testDb.raw);
    await call("POST", `/analyses/${analysisId}/review`, { state: "approved" });
    const repeat = await call("POST", `/analyses/${analysisId}/review`, {
      state: "approved",
    });
    expect(repeat.status).toBe(409);
    expect(repeat.json).toMatchObject({
      error: "no_change",
      state: "approved",
    });
    expect(rowCount("review_actions")).toBe(1);

    const annotation = await call("POST", `/analyses/${analysisId}/review`, {
      state: "approved",
      note: "Seen in the product demo",
    });
    expect(annotation.status).toBe(201);
    expect(rowCount("review_actions")).toBe(2);
  });
});

describe("queue and summary", () => {
  it("filters the queue and validates query parameters", async () => {
    const high = seedAnalysis(testDb.raw, {
      priority: "high",
      category: "pricing",
    });
    seedAnalysis(testDb.raw, { priority: "low", category: "product" });
    seedAnalysis(testDb.raw, { significant: false });

    const all = await call("GET", "/analyses");
    expect(all.status).toBe(200);
    expect(all.json.analyses).toHaveLength(2);
    expect(
      (await call("GET", "/analyses?priority=high")).json.analyses?.map(
        (item) => item.analysisId,
      ),
    ).toEqual([high.analysisId]);
    expect(
      (await call("GET", `/analyses?competitorId=${high.competitorId}`)).json
        .analyses,
    ).toHaveLength(1);
    expect(
      (await call("GET", "/analyses?includeMinor=true")).json.analyses,
    ).toHaveLength(3);

    expect((await call("GET", "/analyses?state=done")).status).toBe(400);
    expect((await call("GET", "/analyses?limit=1000")).status).toBe(400);
    expect((await call("GET", "/analyses?limit=0")).status).toBe(400);
    expect((await call("GET", "/analyses?unknown=1")).status).toBe(400);
    expect((await call("GET", "/analyses?includeMinor=yes")).status).toBe(400);
  });

  it("pages with a cursor", async () => {
    [1, 2, 3].forEach(() => seedAnalysis(testDb.raw));
    const first = await call("GET", "/analyses?limit=2");
    expect(first.json.analyses).toHaveLength(2);
    expect(first.json.nextCursor).not.toBeNull();
    const second = await call(
      "GET",
      `/analyses?limit=2&before=${first.json.nextCursor}`,
    );
    expect(second.json.analyses).toHaveLength(1);
    expect(second.json.nextCursor).toBeNull();
  });

  it("returns counts per review state", async () => {
    const a = seedAnalysis(testDb.raw);
    seedAnalysis(testDb.raw);
    await call("POST", `/analyses/${a.analysisId}/review`, {
      state: "needs_review",
    });
    const summary = await call("GET", "/review/summary");
    expect(summary.status).toBe(200);
    expect(summary.json.counts).toEqual({
      pending: 1,
      approved: 0,
      rejected: 0,
      needs_review: 1,
    });
    expect((await call("GET", "/review/summary?bogus=1")).status).toBe(400);
  });
});

describe("deleting reviewed findings", () => {
  async function seedReviewed() {
    const seeded = seedAnalysis(testDb.raw);
    await call("POST", `/analyses/${seeded.analysisId}/review`, {
      state: "approved",
      note: "Checked",
    });
    return seeded;
  }

  it("still deletes pages and competitors that have no reviewed findings", async () => {
    const page = seedAnalysis(testDb.raw);
    const competitor = seedAnalysis(testDb.raw);
    expect((await call("DELETE", `/pages/${page.pageId}`)).status).toBe(204);
    expect(
      (await call("DELETE", `/competitors/${competitor.competitorId}`)).status,
    ).toBe(204);
    expect(rowCount("ai_analyses")).toBe(0);
  });

  it("refuses to delete a page with reviewed findings unless forced", async () => {
    const { pageId, analysisId } = await seedReviewed();
    const refused = await call("DELETE", `/pages/${pageId}`);
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({
      error: "has_reviewed_findings",
      reviewedFindings: 1,
    });
    expect(rowCount("monitored_pages")).toBe(1);
    expect(rowCount("review_actions")).toBe(1);

    expect((await call("DELETE", `/pages/${pageId}?force=true`)).status).toBe(
      204,
    );
    expect(rowCount("monitored_pages")).toBe(0);
    expect(rowCount("ai_analyses")).toBe(0);
    expect(rowCount("review_actions")).toBe(0);
    expect((await call("GET", `/analyses/${analysisId}/reviews`)).status).toBe(
      404,
    );
  });

  it("applies the same rule to competitors", async () => {
    const { competitorId } = await seedReviewed();
    const refused = await call("DELETE", `/competitors/${competitorId}`);
    expect(refused.status).toBe(409);
    expect(refused.json.error).toBe("has_reviewed_findings");
    expect(rowCount("competitors")).toBe(1);

    // Only the exact value true overrides the guard.
    expect(
      (await call("DELETE", `/competitors/${competitorId}?force=yes`)).status,
    ).toBe(409);
    expect(
      (await call("DELETE", `/competitors/${competitorId}?force=true`)).status,
    ).toBe(204);
    expect(rowCount("competitors")).toBe(0);
  });

  it("does not count findings that were only analyzed, not reviewed", async () => {
    const { pageId } = seedAnalysis(testDb.raw);
    expect((await call("DELETE", `/pages/${pageId}`)).status).toBe(204);
  });

  it("keeps answering 404 for unknown ids and 400 for bad ids", async () => {
    expect((await call("DELETE", "/pages/999")).status).toBe(404);
    expect((await call("DELETE", "/competitors/999")).status).toBe(404);
    expect((await call("DELETE", "/pages/abc")).status).toBe(400);
  });
});

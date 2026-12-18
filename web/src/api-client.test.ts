// FILE: web/src/api-client.test.ts
// Tests for the API client: request shape, error handling, and runtime checks of every response.
import { describe, expect, it, vi } from "vitest";
import {
  ApiError,
  createCompetitor,
  createPage,
  fetchAnalysisDetail,
  fetchCompetitors,
  fetchPages,
  fetchHealth,
  fetchReviewCounts,
  fetchReviewHistory,
  fetchReviewQueue,
  fetchScheduleStatus,
  fetchSession,
  login,
  logout,
  postReview,
  updateCompetitor,
  updatePage,
} from "./api-client";

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

function stubFetch(response: Response | Error) {
  const stub = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
    if (response instanceof Error) throw response;
    return response.clone();
  });
  vi.stubGlobal("fetch", stub);
  return stub;
}

const scheduleStatus = {
  enabled: true,
  windowHours: 48,
  scheduledRuns: {
    total: 4,
    succeeded: 3,
    partial: 0,
    failed: 1,
    running: 0,
    abandoned: 0,
  },
  errorReasons: [{ reason: "timeout", count: 1 }],
  lastScheduledRunAt: "2026-12-12T12:00:00.000Z",
  duePages: 2,
  pendingAnalyses: 1,
  analysesInWindow: 3,
  pagesWithRepeatedFailures: [{ pageId: 5, consecutiveFailures: 10 }],
};

describe("sessions", () => {
  it("reads whether the session is valid", async () => {
    const stub = stubFetch(json({ authenticated: true }));
    expect(await fetchSession()).toBe(true);
    expect(stub.mock.calls[0]?.[0]).toBe("/api/auth/session");

    stubFetch(json({ authenticated: false }));
    expect(await fetchSession()).toBe(false);
  });

  it("rejects an unexpected answer and passes network failures on", async () => {
    stubFetch(json({ authenticated: "yes" }));
    await expect(fetchSession()).rejects.toThrow("unexpected response");
    stubFetch(new TypeError("Failed to fetch"));
    await expect(fetchSession()).rejects.toThrow("Failed to fetch");
  });

  it("signs in with a JSON body and signs out", async () => {
    const stub = stubFetch(json({ authenticated: true }));
    await login("the-key");
    const [path, init] = stub.mock.calls[0] ?? [];
    expect(path).toBe("/api/auth/login");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(JSON.stringify({ accessKey: "the-key" }));
    expect(new Headers(init?.headers).get("content-type")).toBe(
      "application/json",
    );

    const logoutStub = stubFetch(json({ authenticated: false }));
    await logout();
    expect(logoutStub.mock.calls[0]?.[0]).toBe("/api/auth/logout");
  });

  it("turns a refused sign-in into an ApiError with status and code", async () => {
    stubFetch(json({ error: "invalid_credentials" }, 401));
    const error = await login("wrong").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 401, code: "invalid_credentials" });

    stubFetch(new Response("<html>bad gateway</html>", { status: 502 }));
    expect(await login("x").catch((caught: unknown) => caught)).toMatchObject({
      status: 502,
      code: null,
    });
  });
});

describe("owner data", () => {
  it("reads the review counts", async () => {
    stubFetch(
      json({
        counts: { pending: 2, approved: 1, rejected: 0, needs_review: 3 },
      }),
    );
    expect(await fetchReviewCounts()).toEqual({
      pending: 2,
      approved: 1,
      rejected: 0,
      needs_review: 3,
    });
  });

  it("rejects incomplete or wrongly typed counts", async () => {
    stubFetch(json({ counts: { pending: 2 } }));
    await expect(fetchReviewCounts()).rejects.toThrow("unexpected response");
    stubFetch(
      json({
        counts: { pending: "2", approved: 1, rejected: 0, needs_review: 3 },
      }),
    );
    await expect(fetchReviewCounts()).rejects.toThrow("unexpected response");
  });

  it("reports an ended session as a 401 ApiError", async () => {
    stubFetch(json({ error: "unauthorized" }, 401));
    expect(
      await fetchReviewCounts().catch((caught: unknown) => caught),
    ).toMatchObject({
      status: 401,
      code: "unauthorized",
    });
  });

  it("reads the schedule status for a window of hours", async () => {
    const stub = stubFetch(json({ status: scheduleStatus }));
    expect(await fetchScheduleStatus(24)).toEqual(scheduleStatus);
    expect(stub.mock.calls[0]?.[0]).toBe("/api/owner/schedule/status?hours=24");
  });

  it("rejects a schedule status with missing or wrongly typed parts", async () => {
    for (const broken of [
      { ...scheduleStatus, enabled: "on" },
      { ...scheduleStatus, scheduledRuns: { total: 1 } },
      { ...scheduleStatus, errorReasons: [{ reason: 1, count: 1 }] },
      { ...scheduleStatus, lastScheduledRunAt: 5 },
      { ...scheduleStatus, pagesWithRepeatedFailures: [{ pageId: "5" }] },
    ]) {
      stubFetch(json({ status: broken }));
      await expect(fetchScheduleStatus()).rejects.toThrow(
        "unexpected response",
      );
    }
  });

  it("accepts a status that has never run", async () => {
    stubFetch(
      json({ status: { ...scheduleStatus, lastScheduledRunAt: null } }),
    );
    expect((await fetchScheduleStatus()).lastScheduledRunAt).toBeNull();
  });
});

describe("health", () => {
  it("returns the payload even when the API is degraded", async () => {
    const body = {
      status: "degraded",
      databases: { private: "ok", demo: "unavailable" },
      timestamp: "2026-12-12T12:00:00.000Z",
    };
    stubFetch(json(body, 503));
    expect(await fetchHealth()).toEqual(body);
  });

  it("rejects a payload that is not a health report", async () => {
    stubFetch(json({ status: "ok" }));
    await expect(fetchHealth()).rejects.toThrow("unexpected response");
    stubFetch(new Response("not json", { status: 200 }));
    await expect(fetchHealth()).rejects.toThrow("unexpected response");
  });
});

const queueItem = {
  analysisId: 12,
  changeId: 3,
  pageId: 2,
  pageUrl: "https://example.test/pricing",
  pageLabel: "Pricing",
  competitorId: 1,
  competitorName: "Acme",
  title: "Pro plan price rises",
  category: "pricing",
  priority: "high",
  confidence: 0.8,
  significant: true,
  superseded: false,
  reviewState: "pending",
  reviewNote: null,
  reviewedAt: null,
  createdAt: "2026-12-12T12:00:00.000Z",
};

describe("review queue", () => {
  it("builds the request from the options and reads the page", async () => {
    const stub = stubFetch(json({ analyses: [queueItem], nextCursor: 12 }));
    const page = await fetchReviewQueue({
      state: "approved",
      includeMinor: true,
      limit: 25,
      before: 40,
    });
    expect(page).toEqual({ items: [queueItem], nextCursor: 12 });
    expect(stub.mock.calls[0]?.[0]).toBe(
      "/api/owner/analyses?state=approved&includeMinor=true&limit=25&before=40",
    );

    const plain = stubFetch(json({ analyses: [], nextCursor: null }));
    await fetchReviewQueue();
    expect(plain.mock.calls[0]?.[0]).toBe("/api/owner/analyses");
  });

  it("rejects items and cursors of the wrong type", async () => {
    for (const broken of [
      { analyses: [{ ...queueItem, reviewState: "done" }], nextCursor: null },
      { analyses: [{ ...queueItem, analysisId: "12" }], nextCursor: null },
      { analyses: [{ ...queueItem, title: 5 }], nextCursor: null },
      { analyses: [queueItem], nextCursor: "12" },
      { analyses: "none", nextCursor: null },
    ]) {
      stubFetch(json(broken));
      await expect(fetchReviewQueue()).rejects.toThrow("unexpected response");
    }
  });

  it("asks for the counts that include minor findings when told to", async () => {
    const stub = stubFetch(
      json({
        counts: { pending: 1, approved: 0, rejected: 0, needs_review: 0 },
      }),
    );
    await fetchReviewCounts(undefined, { includeMinor: true });
    expect(stub.mock.calls[0]?.[0]).toBe(
      "/api/owner/review/summary?includeMinor=true",
    );
  });
});

const finding = {
  significant: true,
  category: "pricing",
  title: "Pro plan price rises",
  observed_change: "49 became 59.",
  interpretation: "About 20 percent more.",
  potential_impact: "Buyers may leave.",
  priority: "high",
  confidence: 0.8,
  uncertainty: "One page only.",
  evidence: [{ source: "after", quote: "Pro 59 per month" }],
};
const provenance = {
  competitor: "Acme",
  page: {
    label: "Pricing",
    url: "https://example.test/pricing",
    category: "marketing",
  },
  detectedAt: "2026-12-12T10:00:00.000Z",
  analyzedAt: "2026-12-12T10:05:00.000Z",
  model: "@cf/openai/gpt-oss-20b",
  promptVersion: "analysis-v2",
  deterministic: { types: ["text"], score: 0.5 },
  flags: { injectionSuspected: true },
};
const analysis = {
  id: 12,
  changeId: 3,
  status: "succeeded",
  title: "Pro plan price rises",
  category: "pricing",
  priority: "high",
  confidence: 0.8,
  reviewState: "approved",
  createdAt: "2026-12-12T10:05:00.000Z",
  output: { finding, provenance },
  error: null,
};

describe("finding detail", () => {
  it("reads the finding and where it came from", async () => {
    const stub = stubFetch(json({ analysis }));
    const detail = await fetchAnalysisDetail(12);
    expect(stub.mock.calls[0]?.[0]).toBe("/api/owner/analyses/12");
    expect(detail).toMatchObject({
      id: 12,
      status: "succeeded",
      reviewState: "approved",
      confidence: 0.8,
      finding: {
        title: "Pro plan price rises",
        evidence: [{ source: "after", quote: "Pro 59 per month" }],
      },
      provenance: {
        competitor: "Acme",
        injectionSuspected: true,
        deterministic: { types: ["text"], score: 0.5 },
      },
    });
  });

  it("keeps the analysis when the stored output cannot be read", async () => {
    for (const output of [
      null,
      {},
      {
        finding: { ...finding, evidence: [{ source: "middle", quote: "x" }] },
        provenance,
      },
      { finding: { ...finding, confidence: "high" }, provenance },
    ]) {
      stubFetch(json({ analysis: { ...analysis, output } }));
      const detail = await fetchAnalysisDetail(12);
      expect(detail.id).toBe(12);
      expect(detail.finding).toBeNull();
    }
    stubFetch(
      json({
        analysis: {
          ...analysis,
          output: { finding, provenance: { competitor: "Acme" } },
        },
      }),
    );
    const partial = await fetchAnalysisDetail(12);
    expect(partial.finding).not.toBeNull();
    expect(partial.provenance).toBeNull();
  });

  it("reads a failed analysis", async () => {
    stubFetch(
      json({
        analysis: {
          ...analysis,
          status: "failed",
          title: null,
          category: null,
          priority: null,
          confidence: null,
          output: null,
          error: "model_error: timeout",
        },
      }),
    );
    expect(await fetchAnalysisDetail(12)).toMatchObject({
      status: "failed",
      error: "model_error: timeout",
      title: null,
      confidence: null,
    });
  });

  it("rejects an answer without the basic fields and passes a 404 on", async () => {
    stubFetch(json({ analysis: { id: 12 } }));
    await expect(fetchAnalysisDetail(12)).rejects.toThrow(
      "unexpected response",
    );
    stubFetch(json({ analysis: { ...analysis, reviewState: "done" } }));
    await expect(fetchAnalysisDetail(12)).rejects.toThrow(
      "unexpected response",
    );
    stubFetch(json({ error: "not_found" }, 404));
    expect(
      await fetchAnalysisDetail(12).catch((caught: unknown) => caught),
    ).toMatchObject({ status: 404, code: "not_found" });
  });
});

describe("review history and decisions", () => {
  const action = {
    id: 1,
    analysisId: 12,
    state: "approved",
    note: "Checked",
    createdAt: "2026-12-12T11:00:00.000Z",
  };

  it("reads the history", async () => {
    const stub = stubFetch(
      json({ reviewState: "approved", reviews: [action] }),
    );
    expect(await fetchReviewHistory(12)).toEqual({
      reviewState: "approved",
      reviews: [action],
    });
    expect(stub.mock.calls[0]?.[0]).toBe("/api/owner/analyses/12/reviews");
    stubFetch(
      json({
        reviewState: "approved",
        reviews: [{ ...action, state: "done" }],
      }),
    );
    await expect(fetchReviewHistory(12)).rejects.toThrow("unexpected response");
  });

  it("sends a decision and reads the stored action", async () => {
    const stub = stubFetch(
      json({ review: action, reviewState: "approved" }, 201),
    );
    expect(await postReview(12, "approved", "Checked")).toEqual({
      review: action,
      reviewState: "approved",
    });
    const [path, init] = stub.mock.calls[0] ?? [];
    expect(path).toBe("/api/owner/analyses/12/review");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(
      JSON.stringify({ state: "approved", note: "Checked" }),
    );
  });

  it("carries the code and the validation messages of a refused decision", async () => {
    stubFetch(json({ error: "no_change", state: "approved" }, 409));
    expect(
      await postReview(12, "approved", "").catch((caught: unknown) => caught),
    ).toMatchObject({ status: 409, code: "no_change", issues: [] });

    stubFetch(
      json(
        {
          error: "invalid_request",
          issues: [
            { path: "note", message: "A rejection needs a reason." },
            { path: "x" },
          ],
        },
        400,
      ),
    );
    expect(
      await postReview(12, "rejected", "").catch((caught: unknown) => caught),
    ).toMatchObject({
      status: 400,
      code: "invalid_request",
      issues: ["A rejection needs a reason."],
    });
  });

  it("rejects an answer that is not a stored action", async () => {
    stubFetch(json({ review: { id: 1 }, reviewState: "approved" }, 201));
    await expect(postReview(12, "approved", "")).rejects.toThrow(
      "unexpected response",
    );
  });
});

const competitorRecord = {
  id: 1,
  name: "OpenAI",
  websiteUrl: "https://openai.com/",
  notes: "",
  isActive: true,
  pageCount: 2,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-02T00:00:00.000Z",
};
const pageRecord = {
  id: 2,
  competitorId: 1,
  url: "https://openai.com/pricing",
  label: "Plans",
  category: "marketing",
  checkIntervalHours: 24,
  isActive: true,
  nextCheckAt: null,
  lastCheckedAt: "2026-12-12T10:00:00.000Z",
  lastHttpStatus: 200,
  consecutiveFailures: 0,
  lastError: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-02T00:00:00.000Z",
};

describe("competitors and pages", () => {
  it("reads the lists and checks every record", async () => {
    const competitors = stubFetch(json({ competitors: [competitorRecord] }));
    expect(await fetchCompetitors()).toEqual([competitorRecord]);
    expect(competitors.mock.calls[0]?.[0]).toBe("/api/owner/competitors");

    const pages = stubFetch(json({ pages: [pageRecord] }));
    expect(await fetchPages(1)).toEqual([pageRecord]);
    expect(pages.mock.calls[0]?.[0]).toBe("/api/owner/competitors/1/pages");

    for (const broken of [
      { competitors: [{ ...competitorRecord, isActive: "yes" }] },
      { competitors: [{ ...competitorRecord, pageCount: "2" }] },
      { competitors: [{ ...competitorRecord, websiteUrl: 5 }] },
    ]) {
      stubFetch(json(broken));
      await expect(fetchCompetitors()).rejects.toThrow("unexpected response");
    }
    for (const broken of [
      { pages: [{ ...pageRecord, checkIntervalHours: "24" }] },
      { pages: [{ ...pageRecord, lastHttpStatus: "200" }] },
      { pages: [{ ...pageRecord, lastError: 3 }] },
    ]) {
      stubFetch(json(broken));
      await expect(fetchPages(1)).rejects.toThrow("unexpected response");
    }
  });

  it("sends changes to the right address and method, and returns the stored record", async () => {
    const created = stubFetch(json({ competitor: competitorRecord }, 201));
    expect(await createCompetitor({ name: "OpenAI" })).toEqual(
      competitorRecord,
    );
    expect(created.mock.calls[0]?.[0]).toBe("/api/owner/competitors");
    expect(created.mock.calls[0]?.[1]?.method).toBe("POST");
    expect(created.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({ name: "OpenAI" }),
    );

    const updated = stubFetch(json({ competitor: competitorRecord }));
    await updateCompetitor(1, { isActive: false });
    expect(updated.mock.calls[0]?.[0]).toBe("/api/owner/competitors/1");
    expect(updated.mock.calls[0]?.[1]?.method).toBe("PATCH");
    expect(updated.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({ isActive: false }),
    );

    const page = stubFetch(json({ page: pageRecord }, 201));
    await createPage(1, {
      url: "https://openai.com/pricing",
      category: "marketing",
    });
    expect(page.mock.calls[0]?.[0]).toBe("/api/owner/competitors/1/pages");
    expect(page.mock.calls[0]?.[1]?.method).toBe("POST");

    const edited = stubFetch(json({ page: pageRecord }));
    await updatePage(2, { label: "Plans" });
    expect(edited.mock.calls[0]?.[0]).toBe("/api/owner/pages/2");
    expect(edited.mock.calls[0]?.[1]?.method).toBe("PATCH");
  });

  it("carries the code and messages of a refused change", async () => {
    stubFetch(json({ error: "duplicate_name" }, 409));
    expect(
      await createCompetitor({ name: "OpenAI" }).catch(
        (caught: unknown) => caught,
      ),
    ).toMatchObject({
      status: 409,
      code: "duplicate_name",
    });
    stubFetch(json({ error: "duplicate_url" }, 409));
    expect(
      await createPage(1, {
        url: "https://openai.com/pricing",
        category: "marketing",
      }).catch((caught: unknown) => caught),
    ).toMatchObject({ status: 409, code: "duplicate_url" });
    stubFetch(
      json(
        {
          error: "invalid_request",
          issues: [{ path: "websiteUrl", message: "Enter a valid URL." }],
        },
        400,
      ),
    );
    expect(
      await updateCompetitor(1, { websiteUrl: "x" }).catch(
        (caught: unknown) => caught,
      ),
    ).toMatchObject({
      status: 400,
      issues: ["Enter a valid URL."],
    });
  });

  it("rejects an answer that is not the stored record", async () => {
    stubFetch(json({ competitor: { id: 1 } }));
    await expect(updateCompetitor(1, { name: "x" })).rejects.toThrow(
      "unexpected response",
    );
    stubFetch(json({ page: null }));
    await expect(updatePage(2, { label: "x" })).rejects.toThrow(
      "unexpected response",
    );
    stubFetch(json({}));
    await expect(createCompetitor({ name: "x" })).rejects.toThrow(
      "unexpected response",
    );
  });
});

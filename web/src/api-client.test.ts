// FILE: web/src/api-client.test.ts
// Tests for the API client: request shape, error handling, and runtime checks of every response.
import { describe, expect, it, vi } from "vitest";
import {
  ApiError,
  fetchHealth,
  fetchReviewCounts,
  fetchScheduleStatus,
  fetchSession,
  login,
  logout,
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

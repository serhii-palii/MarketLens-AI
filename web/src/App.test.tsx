// FILE: web/src/App.test.tsx
// Tests for the application: sign-in, session handling, the overview screen, and error states.
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { formatAgo } from "./pages/OverviewPage";

type Handler = (init?: RequestInit) => Response;

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const COUNTS = {
  counts: { pending: 4, approved: 7, rejected: 2, needs_review: 1 },
};
const HEALTH = {
  status: "ok",
  databases: { private: "ok", demo: "ok" },
  timestamp: "2026-12-12T12:00:00.000Z",
};
const SCHEDULE = {
  enabled: true,
  windowHours: 48,
  scheduledRuns: {
    total: 12,
    succeeded: 10,
    partial: 0,
    failed: 2,
    running: 0,
    abandoned: 0,
  },
  errorReasons: [],
  lastScheduledRunAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  duePages: 3,
  pendingAnalyses: 2,
  analysesInWindow: 6,
  pagesWithRepeatedFailures: [],
};

let calls: string[];

function mockApi(routes: Record<string, Handler>) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? "GET"} ${String(input)}`;
      calls.push(key);
      const handler = routes[key];
      if (!handler) throw new Error(`Unexpected request: ${key}`);
      return handler(init);
    }),
  );
}

const signedInRoutes = (
  overrides: Record<string, Handler> = {},
): Record<string, Handler> => ({
  "GET /api/auth/session": () => json({ authenticated: true }),
  "GET /api/owner/review/summary": () => json(COUNTS),
  "GET /api/owner/schedule/status?hours=48": () => json({ status: SCHEDULE }),
  "GET /api/health": () => json(HEALTH),
  "POST /api/auth/logout": () => json({ authenticated: false }),
  ...overrides,
});

function renderApp(path = "/") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  calls = [];
});
afterEach(cleanup);

describe("signing in", () => {
  it("shows the sign-in form when there is no session, without loading owner data", async () => {
    mockApi({ "GET /api/auth/session": () => json({ authenticated: false }) });
    renderApp();
    expect(await screen.findByLabelText("Owner access key")).toBeTruthy();
    expect(calls).toEqual(["GET /api/auth/session"]);
  });

  it("signs in with the key and then shows the overview", async () => {
    let signedIn = false;
    mockApi(
      signedInRoutes({
        "GET /api/auth/session": () => json({ authenticated: signedIn }),
        "POST /api/auth/login": (init) => {
          expect(init?.body).toBe(JSON.stringify({ accessKey: "my-key" }));
          signedIn = true;
          return json({ authenticated: true });
        },
      }),
    );
    renderApp();
    fireEvent.change(await screen.findByLabelText("Owner access key"), {
      target: { value: "my-key" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(
      await screen.findByRole("heading", { name: "Overview" }),
    ).toBeTruthy();
    expect(await screen.findByText("Pending")).toBeTruthy();
  });

  it("says the key is wrong and clears it", async () => {
    mockApi({
      "GET /api/auth/session": () => json({ authenticated: false }),
      "POST /api/auth/login": () => json({ error: "invalid_credentials" }, 401),
    });
    renderApp();
    const input =
      await screen.findByLabelText<HTMLInputElement>("Owner access key");
    fireEvent.change(input, { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByText("That key is not correct.")).toBeTruthy();
    expect(input.value).toBe("");
    expect(screen.queryByRole("heading", { name: "Overview" })).toBeNull();
  });

  it("explains rate limiting, missing server setup, and an unreachable server", async () => {
    const cases: [Handler, string][] = [
      [
        () => json({ error: "too_many_attempts" }, 429),
        "Too many failed attempts today. Try again tomorrow.",
      ],
      [
        () => json({ error: "owner_access_not_configured" }, 503),
        "Sign-in is not set up on this server.",
      ],
      [
        () => {
          throw new TypeError("Failed to fetch");
        },
        "Could not reach the server. Check your connection and try again.",
      ],
    ];
    for (const [handler, message] of cases) {
      cleanup();
      mockApi({
        "GET /api/auth/session": () => json({ authenticated: false }),
        "POST /api/auth/login": handler,
      });
      renderApp();
      fireEvent.change(await screen.findByLabelText("Owner access key"), {
        target: { value: "k" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
      expect(await screen.findByText(message)).toBeTruthy();
    }
  });

  it("does not send an empty key", async () => {
    mockApi({ "GET /api/auth/session": () => json({ authenticated: false }) });
    renderApp();
    const button = await screen.findByRole("button", { name: "Sign in" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button);
    expect(calls).toEqual(["GET /api/auth/session"]);
  });
});

describe("session handling", () => {
  it("sends signed-out visitors to the sign-in page from any address", async () => {
    mockApi({ "GET /api/auth/session": () => json({ authenticated: false }) });
    renderApp("/somewhere/else");
    expect(await screen.findByLabelText("Owner access key")).toBeTruthy();
  });

  it("signs out and returns to the sign-in page", async () => {
    mockApi(signedInRoutes());
    renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    expect(await screen.findByLabelText("Owner access key")).toBeTruthy();
    expect(calls).toContain("POST /api/auth/logout");
  });

  it("signs out locally even when the sign-out request fails", async () => {
    mockApi(
      signedInRoutes({
        "POST /api/auth/logout": () => {
          throw new TypeError("Failed to fetch");
        },
      }),
    );
    renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    expect(await screen.findByLabelText("Owner access key")).toBeTruthy();
  });

  it("returns to sign-in when the session has ended", async () => {
    mockApi(
      signedInRoutes({
        "GET /api/owner/review/summary": () =>
          json({ error: "unauthorized" }, 401),
      }),
    );
    renderApp();
    expect(await screen.findByLabelText("Owner access key")).toBeTruthy();
  });

  it("offers a retry when the API cannot be reached", async () => {
    let reachable = false;
    mockApi(
      signedInRoutes({
        "GET /api/auth/session": () => {
          if (!reachable) throw new TypeError("Failed to fetch");
          return json({ authenticated: true });
        },
      }),
    );
    renderApp();
    expect(
      await screen.findByText(/Could not reach the API: Failed to fetch/),
    ).toBeTruthy();
    reachable = true;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("heading", { name: "Overview" }),
    ).toBeTruthy();
  });

  it("shows a not-found page inside the shell for unknown addresses", async () => {
    mockApi(signedInRoutes());
    renderApp("/nothing-here");
    expect(
      await screen.findByRole("heading", { name: "Page not found" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
  });

  it("leaves the sign-in page once signed in", async () => {
    mockApi(signedInRoutes());
    renderApp("/login");
    expect(
      await screen.findByRole("heading", { name: "Overview" }),
    ).toBeTruthy();
  });
});

describe("overview", () => {
  it("shows the review counts, schedule status, and connection", async () => {
    mockApi(signedInRoutes());
    renderApp();
    const review = await screen.findByRole("region", { name: "Review queue" });
    await waitFor(() => expect(review.textContent).toContain("Pending"));
    for (const text of [
      "Needs review",
      "Approved",
      "Rejected",
      "4",
      "7",
      "2",
      "1",
    ])
      expect(review.textContent).toContain(text);

    const schedule = await screen.findByRole("region", {
      name: "Scheduled monitoring",
    });
    await waitFor(() => expect(schedule.textContent).toContain("Switched on"));
    expect(schedule.textContent).toContain("last run 5 minutes ago");
    expect(schedule.textContent).toContain("Runs, last 48 h");
    expect(screen.queryByText(/cut off/)).toBeNull();

    const connection = await screen.findByRole("region", {
      name: "Backend connection",
    });
    await waitFor(() =>
      expect(connection.textContent).toContain("Private database"),
    );
    expect(connection.textContent).not.toContain("Unavailable");
  });

  it("explains that scheduled monitoring is off", async () => {
    mockApi(
      signedInRoutes({
        "GET /api/owner/schedule/status?hours=48": () =>
          json({
            status: { ...SCHEDULE, enabled: false, lastScheduledRunAt: null },
          }),
      }),
    );
    renderApp();
    expect(await screen.findByText("Switched off")).toBeTruthy();
    expect(screen.getByText(/only checked when you ask/)).toBeTruthy();
    expect(screen.getByText(/no scheduled run yet/)).toBeTruthy();
  });

  it("warns about runs that were cut off and lists failing pages", async () => {
    mockApi(
      signedInRoutes({
        "GET /api/owner/schedule/status?hours=48": () =>
          json({
            status: {
              ...SCHEDULE,
              scheduledRuns: { ...SCHEDULE.scheduledRuns, abandoned: 2 },
              pagesWithRepeatedFailures: [
                { pageId: 5, consecutiveFailures: 10 },
              ],
            },
          }),
      }),
    );
    renderApp();
    expect(
      await screen.findByText(/2 runs were cut off before finishing/),
    ).toBeTruthy();
    expect(screen.getByText("Page #5 failed 10 times in a row")).toBeTruthy();
  });

  it("keeps the other cards working when one request fails", async () => {
    mockApi(
      signedInRoutes({
        "GET /api/owner/schedule/status?hours=48": () =>
          json({ error: "internal_error" }, 500),
      }),
    );
    renderApp();
    expect(
      await screen.findByText(
        /Could not load the schedule status: internal_error/,
      ),
    ).toBeTruthy();
    expect(
      (await screen.findByRole("region", { name: "Review queue" })).textContent,
    ).toContain("Pending");
  });

  it("shows an unavailable database", async () => {
    mockApi(
      signedInRoutes({
        "GET /api/health": () =>
          json(
            {
              ...HEALTH,
              status: "degraded",
              databases: { private: "ok", demo: "unavailable" },
            },
            503,
          ),
      }),
    );
    renderApp();
    expect(await screen.findByText("Unavailable")).toBeTruthy();
  });

  it("loads everything again on refresh", async () => {
    mockApi(signedInRoutes());
    renderApp();
    await screen.findByText("Pending");
    const before = calls.filter(
      (call) => call === "GET /api/owner/review/summary",
    ).length;
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() =>
      expect(
        calls.filter((call) => call === "GET /api/owner/review/summary").length,
      ).toBe(before + 1),
    );
  });
});

describe("formatAgo", () => {
  const now = new Date("2026-12-12T12:00:00.000Z");
  const ago = (minutes: number) =>
    new Date(now.getTime() - minutes * 60_000).toISOString();

  it("describes recent and older times", () => {
    expect(formatAgo(ago(0), now)).toBe("just now");
    expect(formatAgo(ago(1), now)).toBe("1 minute ago");
    expect(formatAgo(ago(59), now)).toBe("59 minutes ago");
    expect(formatAgo(ago(60), now)).toBe("1 hour ago");
    expect(formatAgo(ago(60 * 47), now)).toBe("47 hours ago");
    expect(formatAgo(ago(60 * 24 * 3), now)).toBe("3 days ago");
  });

  it("copes with future and unreadable values", () => {
    expect(formatAgo(ago(-30), now)).toBe("just now");
    expect(formatAgo("not a date", now)).toBe("unknown");
  });
});

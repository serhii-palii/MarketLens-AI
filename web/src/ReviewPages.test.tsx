// FILE: web/src/ReviewPages.test.tsx
// Tests for the review screens: the queue with its filters, the finding page, and recording decisions.
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { json, mockApi, renderApp, type Handler } from "./test-utils";

const NOW = Date.now();
const iso = (minutesAgo: number): string =>
  new Date(NOW - minutesAgo * 60_000).toISOString();

const item = (overrides: Record<string, unknown> = {}) => ({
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
  createdAt: iso(30),
  ...overrides,
});

const COUNTS = {
  counts: { pending: 2, needs_review: 1, approved: 3, rejected: 0 },
};
const queue = (items: unknown[], nextCursor: number | null = null) =>
  json({ analyses: items, nextCursor });

const baseRoutes = (
  overrides: Record<string, Handler> = {},
): Record<string, Handler> => ({
  "GET /api/auth/session": () => json({ authenticated: true }),
  "GET /api/owner/review/summary": () => json(COUNTS),
  "GET /api/owner/review/summary?includeMinor=true": () => json(COUNTS),
  "POST /api/auth/logout": () => json({ authenticated: false }),
  ...overrides,
});

afterEach(cleanup);

describe("review queue", () => {
  it("lists findings of the selected state with counts for every state", async () => {
    mockApi(
      baseRoutes({
        "GET /api/owner/analyses?state=pending": () =>
          queue([
            item(),
            item({
              analysisId: 9,
              title: "New free trial banner",
              priority: "low",
              category: "messaging",
            }),
          ]),
      }),
    );
    renderApp("/review");

    const row = await screen.findByRole("link", {
      name: /Pro plan price rises/,
    });
    expect(row.getAttribute("href")).toBe("/review/12");
    expect(row.textContent).toContain("Acme · Pricing");
    expect(row.textContent).toContain("High priority");
    expect(row.textContent).toContain("Analyzed 30 minutes ago");
    expect(
      screen.getByRole("link", { name: /New free trial banner/ }),
    ).toBeTruthy();

    // The counts load separately from the list, so wait for the tab that carries one.
    const pendingTab = await screen.findByRole("link", { name: "Pending 2" });
    expect(pendingTab.getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Needs review 1" })).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Approved 3" })
        .getAttribute("aria-current"),
    ).toBeNull();
    expect(screen.getByRole("link", { name: "Rejected 0" })).toBeTruthy();
  });

  it("switches to another state and loads its findings", async () => {
    const calls = mockApi(
      baseRoutes({
        "GET /api/owner/analyses?state=pending": () => queue([item()]),
        "GET /api/owner/analyses?state=approved": () =>
          queue([
            item({
              analysisId: 5,
              title: "Approved earlier",
              reviewState: "approved",
              reviewNote: "Checked the live page",
            }),
          ]),
      }),
    );
    renderApp("/review");
    await screen.findByText("Pro plan price rises");
    fireEvent.click(await screen.findByRole("link", { name: "Approved 3" }));

    const row = await screen.findByRole("link", { name: /Approved earlier/ });
    expect(row.textContent).toContain("note: Checked the live page");
    expect(screen.queryByText("Pro plan price rises")).toBeNull();
    expect(calls).toContain("GET /api/owner/analyses?state=approved");
  });

  it("falls back to pending for an unknown state in the address", async () => {
    const calls = mockApi(
      baseRoutes({
        "GET /api/owner/analyses?state=pending": () => queue([item()]),
      }),
    );
    renderApp("/review?state=bogus");
    await screen.findByText("Pro plan price rises");
    expect(calls).toContain("GET /api/owner/analyses?state=pending");
  });

  it("says when there is nothing to review", async () => {
    mockApi(
      baseRoutes({ "GET /api/owner/analyses?state=pending": () => queue([]) }),
    );
    renderApp("/review");
    expect(
      await screen.findByText(
        /No pending findings \(findings judged not significant are hidden\)/,
      ),
    ).toBeTruthy();
  });

  it("can include findings judged not significant", async () => {
    const calls = mockApi(
      baseRoutes({
        "GET /api/owner/analyses?state=pending": () => queue([item()]),
        "GET /api/owner/analyses?state=pending&includeMinor=true": () =>
          queue([
            item(),
            item({ analysisId: 7, title: "Wording tweak", significant: false }),
          ]),
      }),
    );
    renderApp("/review");
    await screen.findByText("Pro plan price rises");
    expect(screen.queryByText("Wording tweak")).toBeNull();

    fireEvent.click(
      screen.getByLabelText("Include findings judged not significant"),
    );
    const minor = await screen.findByRole("link", { name: /Wording tweak/ });
    expect(minor.textContent).toContain("Not significant");
    expect(calls).toContain("GET /api/owner/review/summary?includeMinor=true");
  });

  it("loads more findings page by page", async () => {
    const calls = mockApi(
      baseRoutes({
        "GET /api/owner/analyses?state=pending": () => queue([item()], 12),
        "GET /api/owner/analyses?state=pending&before=12": () =>
          queue([item({ analysisId: 9, title: "Older finding" })]),
      }),
    );
    renderApp("/review");
    await screen.findByText("Pro plan price rises");
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));

    expect(await screen.findByText("Older finding")).toBeTruthy();
    expect(screen.getByText("Pro plan price rises")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(calls.filter((call) => call.includes("before=12"))).toHaveLength(1);
  });

  it("keeps the list and the button when loading more fails", async () => {
    mockApi(
      baseRoutes({
        "GET /api/owner/analyses?state=pending": () => queue([item()], 12),
        "GET /api/owner/analyses?state=pending&before=12": () =>
          json({ error: "internal_error" }, 500),
      }),
    );
    renderApp("/review");
    await screen.findByText("Pro plan price rises");
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(
      await screen.findByText(/Could not load more findings: internal_error/),
    ).toBeTruthy();
    expect(screen.getByText("Pro plan price rises")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Load more" })).toBeTruthy();
  });

  it("shows a failed queue request without hiding the rest of the page", async () => {
    mockApi(
      baseRoutes({
        "GET /api/owner/analyses?state=pending": () =>
          json({ error: "internal_error" }, 500),
      }),
    );
    renderApp("/review");
    expect(
      await screen.findByText(
        /Could not load the review queue: internal_error/,
      ),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Review" })).toBeTruthy();
  });

  it("returns to sign-in when the session has ended", async () => {
    mockApi(
      baseRoutes({
        "GET /api/owner/analyses?state=pending": () =>
          json({ error: "unauthorized" }, 401),
      }),
    );
    renderApp("/review");
    expect(await screen.findByLabelText("Owner access key")).toBeTruthy();
  });

  it("is reachable from the navigation and from the overview counts", async () => {
    mockApi(
      baseRoutes({
        "GET /api/owner/schedule/status?hours=48": () =>
          json({ error: "internal_error" }, 500),
        "GET /api/health": () => json({ error: "internal_error" }, 500),
        "GET /api/owner/analyses?state=pending": () => queue([item()]),
        "GET /api/owner/analyses?state=approved": () =>
          queue([item({ analysisId: 5, title: "Approved earlier" })]),
      }),
    );
    renderApp("/");
    const review = await screen.findByRole("region", { name: "Review queue" });
    await waitFor(() =>
      expect(
        within(review).getByRole("link", { name: "Approved" }),
      ).toBeTruthy(),
    );
    fireEvent.click(within(review).getByRole("link", { name: "Approved" }));
    expect(await screen.findByText("Approved earlier")).toBeTruthy();

    fireEvent.click(screen.getByRole("link", { name: "Overview" }));
    await screen.findByRole("heading", { name: "Overview" });
    fireEvent.click(screen.getByRole("link", { name: "Review" }));
    expect(await screen.findByText("Pro plan price rises")).toBeTruthy();
  });
});

const FINDING = {
  significant: true,
  category: "pricing",
  title: "Pro plan price rises",
  observed_change: "The Pro plan price changed from 49 to 59 per month.",
  interpretation: "A price increase of about 20 percent on the middle tier.",
  potential_impact: "May push price-sensitive buyers toward cheaper rivals.",
  priority: "high",
  confidence: 0.8,
  uncertainty: "Only one page was compared.",
  evidence: [
    { source: "before", quote: "Pro 49 per month" },
    { source: "after", quote: "Pro 59 per month" },
  ],
};

const PROVENANCE = {
  competitor: "Acme",
  page: {
    label: "Pricing",
    url: "https://example.test/pricing",
    category: "marketing",
  },
  changeId: 3,
  fromSnapshotId: 1,
  toSnapshotId: 2,
  detectedAt: iso(120),
  analyzedAt: iso(90),
  model: "@cf/openai/gpt-oss-20b",
  promptVersion: "analysis-v2",
  deterministic: { types: ["text", "price"], score: 0.62 },
  toolCalls: [],
  flags: { injectionSuspected: false },
};

const detail = (overrides: Record<string, unknown> = {}) =>
  json({
    analysis: {
      id: 12,
      changeId: 3,
      status: "succeeded",
      title: "Pro plan price rises",
      category: "pricing",
      priority: "high",
      confidence: 0.8,
      model: "@cf/openai/gpt-oss-20b",
      promptVersion: "analysis-v2",
      reviewState: "pending",
      createdAt: iso(90),
      output: { finding: FINDING, provenance: PROVENANCE },
      error: null,
      tokensIn: 100,
      tokensOut: 50,
      neuronsEstimate: 5,
      ...overrides,
    },
  });

const reviewAction = (id: number, state: string, note: string) => ({
  id,
  analysisId: 12,
  state,
  note,
  createdAt: iso(10),
});
const history = (reviews: unknown[] = [], reviewState = "pending") =>
  json({ reviewState, reviews });

const findingRoutes = (overrides: Record<string, Handler> = {}) =>
  baseRoutes({
    "GET /api/owner/analyses/12": () => detail(),
    "GET /api/owner/analyses/12/reviews": () => history(),
    ...overrides,
  });

describe("finding page", () => {
  it("shows the finding, its evidence, where it came from, and an empty history", async () => {
    mockApi(findingRoutes());
    renderApp("/review/12");

    expect(
      await screen.findByRole("heading", { name: "Pro plan price rises" }),
    ).toBeTruthy();
    for (const text of [
      "The Pro plan price changed from 49 to 59 per month.",
      "A price increase of about 20 percent on the middle tier.",
      "May push price-sensitive buyers toward cheaper rivals.",
      "Only one page was compared.",
      "Pro 49 per month",
      "Pro 59 per month",
      "Confidence 80%",
      "High priority",
      "No review decisions yet.",
    ])
      expect(
        screen.getByText((content) => content.includes(text)),
      ).toBeTruthy();
    expect(screen.getByText("Before")).toBeTruthy();
    expect(screen.getByText("After")).toBeTruthy();

    const source = screen.getByRole("region", { name: "Where it came from" });
    expect(source.textContent).toContain("Acme");
    expect(source.textContent).toContain("text, price (score 0.62)");
    expect(source.textContent).toContain("analysis-v2");
    const link = within(source).getByRole("link", { name: "Pricing" });
    expect(link.getAttribute("href")).toBe("https://example.test/pricing");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(
      screen.getByRole("link", { name: "Review queue" }).getAttribute("href"),
    ).toBe("/review");
    expect(screen.queryByText(/Instruction-like text/)).toBeNull();
  });

  it("warns when the page text looked like instructions to the model", async () => {
    mockApi(
      findingRoutes({
        "GET /api/owner/analyses/12": () =>
          detail({
            output: {
              finding: FINDING,
              provenance: {
                ...PROVENANCE,
                flags: { injectionSuspected: true },
              },
            },
          }),
      }),
    );
    renderApp("/review/12");
    expect(
      await screen.findByText(/Instruction-like text was found in the page/),
    ).toBeTruthy();
  });

  it("shows text from pages as plain text, never as markup", async () => {
    const hostile = '<img src=x onerror="alert(1)"> and <b>bold</b>';
    mockApi(
      findingRoutes({
        "GET /api/owner/analyses/12": () =>
          detail({
            output: {
              finding: { ...FINDING, observed_change: hostile },
              provenance: PROVENANCE,
            },
          }),
      }),
    );
    const { container } = renderApp("/review/12");
    expect(await screen.findByText(hostile)).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
  });

  it("still offers a decision when the stored output cannot be read", async () => {
    mockApi(
      findingRoutes({
        "GET /api/owner/analyses/12": () => detail({ output: {} }),
      }),
    );
    renderApp("/review/12");
    expect(
      await screen.findByText(
        "The stored output of this analysis cannot be read.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save decision" })).toBeTruthy();
  });

  it("does not offer a decision for an analysis that did not succeed", async () => {
    mockApi(
      findingRoutes({
        "GET /api/owner/analyses/12": () =>
          detail({
            status: "failed",
            output: null,
            error: "model_error: timeout",
          }),
      }),
    );
    renderApp("/review/12");
    expect(
      await screen.findByText(
        "This analysis did not succeed: model_error: timeout",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save decision" })).toBeNull();
  });

  it("explains a missing finding and an invalid address", async () => {
    mockApi(
      findingRoutes({
        "GET /api/owner/analyses/12": () => json({ error: "not_found" }, 404),
      }),
    );
    renderApp("/review/12");
    expect(
      await screen.findByText("This finding does not exist."),
    ).toBeTruthy();

    cleanup();
    mockApi(findingRoutes());
    renderApp("/review/abc");
    expect(
      await screen.findByRole("heading", { name: "Page not found" }),
    ).toBeTruthy();
  });

  it("returns to sign-in when the session has ended", async () => {
    mockApi(
      findingRoutes({
        "GET /api/owner/analyses/12": () =>
          json({ error: "unauthorized" }, 401),
      }),
    );
    renderApp("/review/12");
    expect(await screen.findByLabelText("Owner access key")).toBeTruthy();
  });

  it("lists earlier decisions, oldest first, with their notes", async () => {
    mockApi(
      findingRoutes({
        "GET /api/owner/analyses/12": () => detail({ reviewState: "approved" }),
        "GET /api/owner/analyses/12/reviews": () =>
          history(
            [
              reviewAction(1, "needs_review", "Check the pricing table"),
              reviewAction(2, "approved", "Matches the page"),
            ],
            "approved",
          ),
      }),
    );
    renderApp("/review/12");
    const history_ = await screen.findByRole("region", {
      name: "Review history",
    });
    await waitFor(() =>
      expect(history_.textContent).toContain("Check the pricing table"),
    );
    const text = history_.textContent ?? "";
    expect(text.indexOf("Check the pricing table")).toBeLessThan(
      text.indexOf("Matches the page"),
    );
    expect(text).toContain("Needs review");
  });
});

describe("recording a decision", () => {
  function reviewRoutes(post: Handler, extra: Record<string, Handler> = {}) {
    return findingRoutes({
      "POST /api/owner/analyses/12/review": post,
      ...extra,
    });
  }

  it("keeps the save button off until a decision is chosen", async () => {
    mockApi(findingRoutes());
    renderApp("/review/12");
    const save = await screen.findByRole("button", { name: "Save decision" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("Approve"));
    expect((save as HTMLButtonElement).disabled).toBe(false);
  });

  it("offers to reopen only a decision that was made", async () => {
    mockApi(findingRoutes());
    renderApp("/review/12");
    await screen.findByLabelText("Approve");
    expect(screen.queryByLabelText("Reopen as pending")).toBeNull();

    cleanup();
    mockApi(
      findingRoutes({
        "GET /api/owner/analyses/12": () => detail({ reviewState: "approved" }),
      }),
    );
    renderApp("/review/12");
    expect(await screen.findByLabelText("Reopen as pending")).toBeTruthy();
  });

  it("saves an approval with its note, then shows the new state and history", async () => {
    let state = "pending";
    let reviews: unknown[] = [];
    let body: unknown = null;
    mockApi(
      reviewRoutes(
        (init) => {
          body = JSON.parse(String(init?.body));
          state = "approved";
          reviews = [
            reviewAction(1, "approved", "  Checked the table  ".trim()),
          ];
          return json({ review: reviews[0], reviewState: "approved" }, 201);
        },
        {
          "GET /api/owner/analyses/12": () => detail({ reviewState: state }),
          "GET /api/owner/analyses/12/reviews": () => history(reviews, state),
        },
      ),
    );
    renderApp("/review/12");
    fireEvent.click(await screen.findByLabelText("Approve"));
    fireEvent.change(screen.getByLabelText("Note"), {
      target: { value: "  Checked the table  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save decision" }));

    expect(await screen.findByText("Decision saved.")).toBeTruthy();
    expect(body).toEqual({ state: "approved", note: "Checked the table" });
    const history_ = screen.getByRole("region", { name: "Review history" });
    await waitFor(() =>
      expect(history_.textContent).toContain("Checked the table"),
    );
    expect(screen.getAllByText("Approved").length).toBeGreaterThan(0);
    expect((screen.getByLabelText("Note") as HTMLTextAreaElement).value).toBe(
      "",
    );
    expect(screen.getByLabelText("Reopen as pending")).toBeTruthy();
  });

  it("asks for a reason before sending a rejection", async () => {
    let posts = 0;
    let body: unknown = null;
    mockApi(
      reviewRoutes((init) => {
        posts += 1;
        body = JSON.parse(String(init?.body));
        return json(
          {
            review: reviewAction(1, "rejected", "Misread the table"),
            reviewState: "rejected",
          },
          201,
        );
      }),
    );
    renderApp("/review/12");
    fireEvent.click(await screen.findByLabelText("Reject"));
    fireEvent.change(screen.getByLabelText("Note"), {
      target: { value: "no" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save decision" }));
    expect(
      await screen.findByText(
        "A rejection needs a reason of at least 5 characters.",
      ),
    ).toBeTruthy();
    expect(posts).toBe(0);

    fireEvent.change(screen.getByLabelText("Note"), {
      target: { value: "Misread the table" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save decision" }));
    expect(await screen.findByText("Decision saved.")).toBeTruthy();
    expect(body).toEqual({ state: "rejected", note: "Misread the table" });
  });

  it("explains each way the API can refuse a decision", async () => {
    const cases: [Response, string][] = [
      [
        json({ error: "no_change", state: "approved" }, 409),
        "Already approved. Add a note to save it as an annotation.",
      ],
      [
        json({ error: "not_reviewable", analysisStatus: "failed" }, 409),
        "This analysis did not succeed, so it cannot be reviewed.",
      ],
      [json({ error: "not_found" }, 404), "This finding no longer exists."],
      [
        json(
          {
            error: "invalid_request",
            issues: [{ path: "note", message: "Too long for this test." }],
          },
          400,
        ),
        "Too long for this test.",
      ],
      [
        json({ error: "internal_error" }, 500),
        "Could not save the decision. Try again.",
      ],
    ];
    for (const [response, message] of cases) {
      cleanup();
      mockApi(reviewRoutes(() => response.clone()));
      renderApp("/review/12");
      fireEvent.click(await screen.findByLabelText("Approve"));
      fireEvent.click(screen.getByRole("button", { name: "Save decision" }));
      expect(await screen.findByText(message)).toBeTruthy();
      expect(screen.queryByText("Decision saved.")).toBeNull();
    }
  });

  it("reports a network failure and keeps what was typed", async () => {
    mockApi(
      reviewRoutes(() => {
        throw new TypeError("Failed to fetch");
      }),
    );
    renderApp("/review/12");
    fireEvent.click(await screen.findByLabelText("Needs review"));
    fireEvent.change(screen.getByLabelText("Note"), {
      target: { value: "Look again on Monday" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save decision" }));
    expect(
      await screen.findByText("Could not save the decision. Try again."),
    ).toBeTruthy();
    expect((screen.getByLabelText("Note") as HTMLTextAreaElement).value).toBe(
      "Look again on Monday",
    );
    expect(
      (screen.getByLabelText("Needs review") as HTMLInputElement).checked,
    ).toBe(true);
  });

  it("returns to sign-in when the session ends while saving", async () => {
    mockApi(reviewRoutes(() => json({ error: "unauthorized" }, 401)));
    renderApp("/review/12");
    fireEvent.click(await screen.findByLabelText("Approve"));
    fireEvent.click(screen.getByRole("button", { name: "Save decision" }));
    expect(await screen.findByLabelText("Owner access key")).toBeTruthy();
  });
});

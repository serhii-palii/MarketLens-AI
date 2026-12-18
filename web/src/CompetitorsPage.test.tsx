// FILE: web/src/CompetitorsPage.test.tsx
// Tests for the competitors screen: listing, editing, pausing, and adding competitors and pages.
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

type Row = Record<string, unknown>;

const competitor = (overrides: Row = {}): Row => ({
  id: 1,
  name: "Test",
  websiteUrl: null,
  notes: "",
  isActive: true,
  pageCount: 1,
  createdAt: iso(5000),
  updatedAt: iso(5000),
  ...overrides,
});

const page = (overrides: Row = {}): Row => ({
  id: 2,
  competitorId: 1,
  url: "https://developers.openai.com/api/docs/pricing",
  label: "",
  category: "marketing",
  checkIntervalHours: 24,
  isActive: true,
  nextCheckAt: iso(-60),
  lastCheckedAt: iso(180),
  lastHttpStatus: 200,
  consecutiveFailures: 0,
  lastError: null,
  createdAt: iso(5000),
  updatedAt: iso(5000),
  ...overrides,
});

// A small stand-in for the API that remembers changes, so a screen reload shows them.
function fakeApi(
  options: {
    competitors?: Row[];
    pages?: Row[];
    failures?: Record<string, Handler>;
  } = {},
) {
  let competitors = options.competitors ?? [competitor()];
  let pages = options.pages ?? [page()];
  const sent: { method: string; path: string; body: unknown }[] = [];
  const record = (
    method: string,
    path: string,
    init?: RequestInit,
  ): unknown => {
    const body: unknown = init?.body ? JSON.parse(String(init.body)) : null;
    sent.push({ method, path, body });
    return body;
  };
  const routes: Record<string, Handler> = {
    "GET /api/auth/session": () => json({ authenticated: true }),
    "GET /api/owner/competitors": () => json({ competitors }),
    "POST /api/owner/competitors": (init) => {
      const body = record("POST", "/competitors", init) as Row;
      const created = competitor({
        id: 9,
        pageCount: 0,
        notes: "",
        websiteUrl: null,
        ...body,
      });
      competitors = [...competitors, created];
      return json({ competitor: created }, 201);
    },
    "PATCH /api/owner/competitors/1": (init) => {
      const body = record("PATCH", "/competitors/1", init) as Row;
      competitors = competitors.map((item) =>
        item["id"] === 1 ? { ...item, ...body } : item,
      );
      return json({ competitor: competitors.find((item) => item["id"] === 1) });
    },
    "POST /api/owner/competitors/1/pages": (init) => {
      const body = record("POST", "/competitors/1/pages", init) as Row;
      const created = page({ id: 20, label: "", ...body });
      pages = [...pages, created];
      return json({ page: created }, 201);
    },
    "PATCH /api/owner/pages/2": (init) => {
      const body = record("PATCH", "/pages/2", init) as Row;
      pages = pages.map((item) =>
        item["id"] === 2 ? { ...item, ...body } : item,
      );
      return json({ page: pages.find((item) => item["id"] === 2) });
    },
    "GET /api/owner/competitors/1/pages": () =>
      json({ pages: pages.filter((item) => item["competitorId"] === 1) }),
    ...options.failures,
  };
  const calls = mockApi(routes);
  return { sent, calls };
}

afterEach(cleanup);

const typeInto = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("competitors list", () => {
  it("shows competitors with their pages and the state of each", async () => {
    fakeApi({
      competitors: [
        competitor({
          name: "Notion",
          websiteUrl: "https://www.notion.com/",
          notes: "Workspace tool",
          pageCount: 2,
        }),
        competitor({ id: 3, name: "Canva", isActive: false, pageCount: 1 }),
      ],
      pages: [
        page({
          id: 2,
          label: "Notion pricing",
          url: "https://www.notion.com/pricing",
          checkIntervalHours: 168,
        }),
        page({
          id: 4,
          url: "https://www.notion.com/product",
          category: "product",
          lastCheckedAt: null,
          isActive: false,
          consecutiveFailures: 9,
          lastError: "http_error",
          lastHttpStatus: 403,
        }),
      ],
      failures: {
        "GET /api/owner/competitors/3/pages": () => json({ pages: [] }),
      },
    });
    renderApp("/competitors");

    const notion = await screen.findByRole("region", { name: /Notion/ });
    await waitFor(() => expect(notion.textContent).toContain("Notion pricing"));
    for (const text of [
      "notion.com",
      "Workspace tool",
      "www.notion.com/pricing",
      "Marketing",
      "Checked weekly",
      "Last check 3 hours ago",
      "www.notion.com/product",
      "Product",
      "Not checked yet",
      "Failing: 9 checks in a row (http_error, HTTP 403)",
    ])
      expect(notion.textContent).toContain(text);
    expect(within(notion).getByText("Paused")).toBeTruthy();
    expect(
      within(notion)
        .getByRole("link", { name: /notion\.com/ })
        .getAttribute("href"),
    ).toBe("https://www.notion.com/");

    const canva = screen.getByRole("region", { name: /Canva/ });
    expect(canva.textContent).toContain("Paused");
    await waitFor(() => expect(canva.textContent).toContain("No pages yet."));
    expect(screen.getByText("2 competitors · 3 pages monitored")).toBeTruthy();
  });

  it("invites you to add the first competitor", async () => {
    fakeApi({ competitors: [], pages: [] });
    renderApp("/competitors");
    expect(await screen.findByText(/No competitors yet/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add competitor" })).toBeTruthy();
  });

  it("is reachable from the navigation", async () => {
    fakeApi();
    renderApp("/review/abc");
    fireEvent.click(await screen.findByRole("link", { name: "Competitors" }));
    expect(
      await screen.findByRole("heading", { name: "Competitors" }),
    ).toBeTruthy();
  });

  it("shows a failed list, a failed page list, and an ended session", async () => {
    fakeApi({
      failures: {
        "GET /api/owner/competitors/1/pages": () =>
          json({ error: "internal_error" }, 500),
      },
    });
    renderApp("/competitors");
    expect(
      await screen.findByText(/Could not load the pages: internal_error/),
    ).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Test" })).toBeTruthy();

    cleanup();
    fakeApi({
      failures: {
        "GET /api/owner/competitors": () =>
          json({ error: "internal_error" }, 500),
      },
    });
    renderApp("/competitors");
    expect(
      await screen.findByText(/Could not load the competitors: internal_error/),
    ).toBeTruthy();

    cleanup();
    fakeApi({
      failures: {
        "GET /api/owner/competitors": () =>
          json({ error: "unauthorized" }, 401),
      },
    });
    renderApp("/competitors");
    expect(await screen.findByLabelText("Owner access key")).toBeTruthy();
  });
});

describe("editing a competitor", () => {
  it("renames a competitor and sends only the name", async () => {
    const { sent } = fakeApi();
    renderApp("/competitors");
    fireEvent.click(await screen.findByRole("button", { name: "Edit Test" }));

    const save = screen.getByRole("button", {
      name: "Save",
    }) as HTMLButtonElement;
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe(
      "Test",
    );
    expect(save.disabled).toBe(true);
    typeInto("Name", "  OpenAI  ");
    expect(save.disabled).toBe(false);
    fireEvent.click(save);

    expect(await screen.findByRole("heading", { name: "OpenAI" })).toBeTruthy();
    expect(sent).toEqual([
      { method: "PATCH", path: "/competitors/1", body: { name: "OpenAI" } },
    ]);
    expect(screen.queryByRole("form")).toBeNull();
  });

  it("clears the website and changes the notes, sending only those", async () => {
    const { sent } = fakeApi({
      competitors: [
        competitor({ websiteUrl: "https://openai.com/", notes: "Old note" }),
      ],
    });
    renderApp("/competitors");
    fireEvent.click(await screen.findByRole("button", { name: "Edit Test" }));
    typeInto("Website", "");
    typeInto("Notes", " New note ");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toEqual({ websiteUrl: null, notes: "New note" });
  });

  it("refuses an empty name without asking the server", async () => {
    const { sent } = fakeApi();
    renderApp("/competitors");
    fireEvent.click(await screen.findByRole("button", { name: "Edit Test" }));
    typeInto("Name", "   ");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Enter a name.")).toBeTruthy();
    expect(sent).toHaveLength(0);
  });

  it("closes without saving on cancel", async () => {
    const { sent } = fakeApi();
    renderApp("/competitors");
    fireEvent.click(await screen.findByRole("button", { name: "Edit Test" }));
    typeInto("Name", "Something else");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("heading", { name: "Test" })).toBeTruthy();
    expect(sent).toHaveLength(0);
  });

  it("explains a refused change and keeps what was typed", async () => {
    const cases: [Response, string][] = [
      [
        json({ error: "duplicate_name" }, 409),
        "A competitor with this name already exists.",
      ],
      [
        json(
          {
            error: "invalid_request",
            issues: [
              { path: "websiteUrl", message: "Enter a valid web address." },
            ],
          },
          400,
        ),
        "Enter a valid web address.",
      ],
      [
        json({ error: "not_found" }, 404),
        "This item no longer exists. Refresh the page.",
      ],
      [json({ error: "internal_error" }, 500), "Could not save. Try again."],
    ];
    for (const [response, message] of cases) {
      cleanup();
      fakeApi({
        failures: { "PATCH /api/owner/competitors/1": () => response.clone() },
      });
      renderApp("/competitors");
      fireEvent.click(await screen.findByRole("button", { name: "Edit Test" }));
      typeInto("Name", "Taken name");
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(await screen.findByText(message)).toBeTruthy();
      expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe(
        "Taken name",
      );
    }
  });

  it("pauses and resumes a competitor", async () => {
    const { sent } = fakeApi();
    renderApp("/competitors");
    fireEvent.click(await screen.findByRole("button", { name: "Pause Test" }));
    fireEvent.click(await screen.findByRole("button", { name: "Resume Test" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.map((item) => item.body)).toEqual([
      { isActive: false },
      { isActive: true },
    ]);
    expect(
      await screen.findByRole("button", { name: "Pause Test" }),
    ).toBeTruthy();
  });

  it("reports a failed pause", async () => {
    fakeApi({
      failures: {
        "PATCH /api/owner/competitors/1": () =>
          json({ error: "internal_error" }, 500),
      },
    });
    renderApp("/competitors");
    fireEvent.click(await screen.findByRole("button", { name: "Pause Test" }));
    expect(await screen.findByText("Could not save. Try again.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Pause Test" })).toBeTruthy();
  });
});

describe("adding a competitor", () => {
  it("adds one with only the fields that were filled in", async () => {
    const { sent } = fakeApi();
    renderApp("/competitors");
    fireEvent.click(
      await screen.findByRole("button", { name: "Add competitor" }),
    );
    expect(screen.queryByRole("button", { name: "Add competitor" })).toBeNull();
    const save = screen.getByRole("button", {
      name: "Save",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    typeInto("Name", " Linear ");
    fireEvent.click(save);

    expect(await screen.findByRole("heading", { name: "Linear" })).toBeTruthy();
    expect(sent).toEqual([
      { method: "POST", path: "/competitors", body: { name: "Linear" } },
    ]);
    expect(screen.getByRole("button", { name: "Add competitor" })).toBeTruthy();
  });

  it("sends the website and notes when they are given", async () => {
    const { sent } = fakeApi();
    renderApp("/competitors");
    fireEvent.click(
      await screen.findByRole("button", { name: "Add competitor" }),
    );
    typeInto("Name", "Linear");
    typeInto("Website", "https://linear.app");
    typeInto("Notes", "Issue tracker");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toEqual({
      name: "Linear",
      websiteUrl: "https://linear.app",
      notes: "Issue tracker",
    });
  });

  it("can be cancelled and reports a duplicate name", async () => {
    fakeApi({
      failures: {
        "POST /api/owner/competitors": () =>
          json({ error: "duplicate_name" }, 409),
      },
    });
    renderApp("/competitors");
    fireEvent.click(
      await screen.findByRole("button", { name: "Add competitor" }),
    );
    typeInto("Name", "Test");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(
      await screen.findByText("A competitor with this name already exists."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Add competitor" })).toBeTruthy();
  });
});

describe("pages", () => {
  const PAGE_NAME = "developers.openai.com/api/docs/pricing";

  it("edits a page, keeps its address fixed, and sends only what changed", async () => {
    const { sent } = fakeApi();
    renderApp("/competitors");
    fireEvent.click(
      await screen.findByRole("button", { name: `Edit page ${PAGE_NAME}` }),
    );

    expect(screen.queryByLabelText("Address")).toBeNull();
    expect(
      screen.getByText("https://developers.openai.com/api/docs/pricing"),
    ).toBeTruthy();
    expect(screen.getByText(/The address cannot be changed/)).toBeTruthy();

    typeInto("Label", "OpenAI API pricing");
    fireEvent.change(screen.getByLabelText("Category"), {
      target: { value: "product" },
    });
    fireEvent.change(screen.getByLabelText("Check"), {
      target: { value: "12" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText("OpenAI API pricing")).toBeTruthy();
    expect(sent).toEqual([
      {
        method: "PATCH",
        path: "/pages/2",
        body: {
          label: "OpenAI API pricing",
          category: "product",
          checkIntervalHours: 12,
        },
      },
    ]);
    expect(screen.getByText("Checked every 12 hours")).toBeTruthy();
  });

  it("sends a single changed field", async () => {
    const { sent } = fakeApi();
    renderApp("/competitors");
    fireEvent.click(
      await screen.findByRole("button", { name: `Edit page ${PAGE_NAME}` }),
    );
    expect(
      (screen.getByRole("button", { name: "Save" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    typeInto("Label", "Pricing");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toEqual({ label: "Pricing" });
  });

  it("pauses and resumes a page", async () => {
    const { sent } = fakeApi();
    renderApp("/competitors");
    fireEvent.click(
      await screen.findByRole("button", { name: `Pause page ${PAGE_NAME}` }),
    );
    expect(
      await screen.findByRole("button", { name: `Resume page ${PAGE_NAME}` }),
    ).toBeTruthy();
    expect(screen.getAllByText("Paused").length).toBeGreaterThan(0);
    expect(sent[0]?.body).toEqual({ isActive: false });
  });

  it("adds a page with its category and interval", async () => {
    const { sent } = fakeApi();
    renderApp("/competitors");
    fireEvent.click(await screen.findByRole("button", { name: "Add page" }));
    typeInto("Address", " https://openai.com/pricing ");
    typeInto("Label", "Plans");
    fireEvent.change(screen.getByLabelText("Category"), {
      target: { value: "product" },
    });
    fireEvent.change(screen.getByLabelText("Check"), {
      target: { value: "168" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText("Plans")).toBeTruthy();
    expect(sent).toEqual([
      {
        method: "POST",
        path: "/competitors/1/pages",
        body: {
          url: "https://openai.com/pricing",
          category: "product",
          checkIntervalHours: 168,
          label: "Plans",
        },
      },
    ]);
  });

  it("starts a new page with the usual defaults and no label", async () => {
    const { sent } = fakeApi();
    renderApp("/competitors");
    fireEvent.click(await screen.findByRole("button", { name: "Add page" }));
    expect(
      (screen.getByRole("button", { name: "Save" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    typeInto("Address", "https://openai.com/pricing");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toEqual({
      url: "https://openai.com/pricing",
      category: "marketing",
      checkIntervalHours: 24,
    });
  });

  it("explains a duplicate or rejected address", async () => {
    const cases: [Response, string][] = [
      [
        json({ error: "duplicate_url" }, 409),
        "This page is already monitored.",
      ],
      [
        json(
          {
            error: "invalid_request",
            issues: [
              { path: "url", message: "Use a public address, without a port." },
            ],
          },
          400,
        ),
        "Use a public address, without a port.",
      ],
    ];
    for (const [response, message] of cases) {
      cleanup();
      fakeApi({
        failures: {
          "POST /api/owner/competitors/1/pages": () => response.clone(),
        },
      });
      renderApp("/competitors");
      fireEvent.click(await screen.findByRole("button", { name: "Add page" }));
      typeInto("Address", "http://localhost:8080/");
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(await screen.findByText(message)).toBeTruthy();
      expect((screen.getByLabelText("Address") as HTMLInputElement).value).toBe(
        "http://localhost:8080/",
      );
    }
  });
});

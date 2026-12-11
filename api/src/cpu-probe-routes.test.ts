// FILE: api/src/cpu-probe-routes.test.ts
// Tests for the temporary CPU probe routes (removed together with them after the CPU spike).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collectPage, type FetchedPage } from "./collection";
import { createSessionToken } from "./owner-auth";
import { extractPage, type ExtractedPage } from "./page-extraction";
import { app } from "./api-routes";
import {
  createTestDatabase,
  noAi,
  seedAnalysis,
  type TestDatabase,
} from "./test-database";

vi.mock("./collection", () => ({ collectPage: vi.fn() }));
vi.mock("./page-extraction", () => ({ extractPage: vi.fn() }));

const SESSION_SECRET = "b2".repeat(32);
const collect = vi.mocked(collectPage);
const extract = vi.mocked(extractPage);

const fetchedPage: FetchedPage = {
  finalUrl: "https://example1.test/pricing",
  status: 200,
  contentType: "text/html",
  html: "<html></html>",
  bytesRead: 2048,
  truncated: false,
  redirects: [],
};
const extractedPage: ExtractedPage = {
  title: "Title",
  metaDescription: "",
  canonicalUrl: null,
  headings: ["Heading"],
  links: ["https://example1.test/a", "https://example1.test/b"],
  paragraphs: ["one", "two", "three"],
  contentHash: "hash-1",
  regionSource: "main",
  regionTruncated: false,
};

interface ProbeBody {
  error?: string;
  stage?: string;
  stages?: string[];
  ok?: boolean;
  reason?: string;
  extracted?: boolean;
  bytesRead?: number;
  regionSource?: string;
  paragraphs?: number;
  textChars?: number;
  recentSnapshots?: number;
  domainFetches?: number;
  writes?: number;
  sameHash?: boolean;
  htmlChars?: number;
  mainStart?: number;
  mainEnd?: number;
}

let testDb: TestDatabase;
let env: Env;
let cookie: string;

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeEach(async () => {
  vi.clearAllMocks();
  collect.mockResolvedValue({ ok: true, page: fetchedPage });
  extract.mockResolvedValue({ ok: true, page: extractedPage });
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

async function probe(path: string, options: { auth?: boolean } = {}) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (options.auth !== false) headers["cookie"] = cookie;
  const response = await app.request(
    `/api/owner${path}`,
    { method: "POST", headers, body: "{}" },
    env,
  );
  return {
    status: response.status,
    json: (await response.json()) as ProbeBody,
  };
}

const pageUrl = (pageId: number): string =>
  String(
    testDb.raw.exec(`SELECT url FROM monitored_pages WHERE id = ${pageId}`)[0]
      ?.values[0]?.[0],
  );

const counter = (scope: string): number =>
  Number(
    testDb.raw.exec(
      `SELECT COALESCE(SUM(value), 0) FROM usage_counters WHERE scope = '${scope}'`,
    )[0]?.values[0]?.[0],
  );

describe("access and validation", () => {
  it("requires an owner session", async () => {
    const { pageId } = seedAnalysis(testDb.raw);
    expect(
      (await probe(`/pages/${pageId}/probe/noop`, { auth: false })).status,
    ).toBe(401);
    expect(collect).not.toHaveBeenCalled();
  });

  it("rejects unknown stages and bad ids, and answers 404 for unknown pages", async () => {
    const { pageId } = seedAnalysis(testDb.raw);
    const bad = await probe(`/pages/${pageId}/probe/everything`);
    expect(bad.status).toBe(400);
    expect(bad.json.stages).toContain("extract2");
    expect((await probe("/pages/abc/probe/page")).status).toBe(400);
    expect((await probe("/pages/999/probe/page")).status).toBe(404);
  });

  it("answers the noop stage without looking at any page", async () => {
    const result = await probe("/pages/999/probe/noop");
    expect(result.status).toBe(200);
    expect(result.json.stage).toBe("noop");
  });
});

describe("database stages", () => {
  it("looks up the page", async () => {
    const { pageId } = seedAnalysis(testDb.raw);
    expect((await probe(`/pages/${pageId}/probe/page`)).json.stage).toBe(
      "page",
    );
  });

  it("reads the counters and snapshots of an unchanged check", async () => {
    const { pageId } = seedAnalysis(testDb.raw);
    const result = await probe(`/pages/${pageId}/probe/reads`);
    expect(result.status).toBe(200);
    expect(result.json).toMatchObject({ domainFetches: 0, recentSnapshots: 2 });
  });

  it("reads the baseline text, and reports a missing baseline", async () => {
    const { pageId } = seedAnalysis(testDb.raw);
    expect((await probe(`/pages/${pageId}/probe/content`)).status).toBe(409);

    testDb.raw.run(
      "UPDATE monitored_pages SET baseline_snapshot_id = (SELECT MIN(id) FROM snapshots WHERE monitored_page_id = ?) WHERE id = ?",
      [pageId, pageId],
    );
    const result = await probe(`/pages/${pageId}/probe/content`);
    expect(result.status).toBe(200);
    expect(result.json.paragraphs).toBeGreaterThanOrEqual(0);
    expect(typeof result.json.textChars).toBe("number");
  });

  it("performs four counter writes in a separate probe scope", async () => {
    const { pageId } = seedAnalysis(testDb.raw);
    const result = await probe(`/pages/${pageId}/probe/writes`);
    expect(result.json.writes).toBe(4);
    expect(counter("probe")).toBe(4);
    expect(counter(`domain:${new URL(pageUrl(pageId)).hostname}`)).toBe(0);
  });
});

describe("network stages", () => {
  it("fetch fetches the page and does not extract", async () => {
    const { pageId } = seedAnalysis(testDb.raw);
    const result = await probe(`/pages/${pageId}/probe/fetch`);
    expect(result.json).toMatchObject({ ok: true, bytesRead: 2048 });
    expect(collect).toHaveBeenCalledTimes(1);
    expect(collect.mock.calls[0]?.[0]).toBe(pageUrl(pageId));
    expect(extract).not.toHaveBeenCalled();
  });

  it("fetch250 reads at most 250 KB, and the other stages use the default cap", async () => {
    const { pageId } = seedAnalysis(testDb.raw);
    await probe(`/pages/${pageId}/probe/fetch250`);
    expect(collect.mock.calls[0]?.[1]?.maxBytes).toBe(250_000);
    expect(extract).not.toHaveBeenCalled();

    await probe(`/pages/${pageId}/probe/fetch`);
    expect(collect.mock.calls[1]?.[1]?.maxBytes).toBeUndefined();
  });

  it("fetch_identity asks every request for an uncompressed response", async () => {
    const { pageId } = seedAnalysis(testDb.raw);
    const stub = vi.fn().mockResolvedValue(new Response("ok"));
    vi.stubGlobal("fetch", stub);
    collect.mockImplementationOnce(async (_url, options) => {
      await options.fetch("https://example.test/robots.txt", {
        headers: { accept: "text/html" },
      });
      return { ok: true, page: fetchedPage };
    });
    const result = await probe(`/pages/${pageId}/probe/fetch_identity`);
    expect(result.json.ok).toBe(true);
    const headers = new Headers(stub.mock.calls[0]?.[1]?.headers);
    expect(headers.get("accept-encoding")).toBe("identity");
    expect(headers.get("accept")).toBe("text/html");
  });

  it("layout reports where the main element sits and does not extract", async () => {
    const { pageId } = seedAnalysis(testDb.raw);
    const html = "<html><body><p>x</p><main>m</main><footer>f</footer></body>";
    collect.mockResolvedValueOnce({
      ok: true,
      page: { ...fetchedPage, html },
    });
    const result = await probe(`/pages/${pageId}/probe/layout`);
    expect(result.json).toMatchObject({
      htmlChars: html.length,
      mainStart: html.indexOf("<main>"),
      mainEnd: html.indexOf("</main>"),
    });
    expect(extract).not.toHaveBeenCalled();

    collect.mockResolvedValueOnce({
      ok: true,
      page: { ...fetchedPage, html: "<html><body>none</body>" },
    });
    const without = await probe(`/pages/${pageId}/probe/layout`);
    expect(without.json).toMatchObject({ mainStart: -1, mainEnd: -1 });
  });

  it("extract fetches once and extracts once", async () => {
    const { pageId } = seedAnalysis(testDb.raw);
    const result = await probe(`/pages/${pageId}/probe/extract`);
    expect(result.json).toMatchObject({
      extracted: true,
      regionSource: "main",
      paragraphs: 3,
    });
    expect(collect).toHaveBeenCalledTimes(1);
    expect(extract).toHaveBeenCalledTimes(1);
    expect(result.json.sameHash).toBeUndefined();
  });

  it("extract2 extracts the same HTML twice", async () => {
    const { pageId } = seedAnalysis(testDb.raw);
    const result = await probe(`/pages/${pageId}/probe/extract2`);
    expect(collect).toHaveBeenCalledTimes(1);
    expect(extract).toHaveBeenCalledTimes(2);
    expect(result.json.sameHash).toBe(true);
  });

  it("reports a failed fetch or extraction instead of failing", async () => {
    const { pageId } = seedAnalysis(testDb.raw);
    collect.mockResolvedValueOnce({ ok: false, reason: "timeout" });
    const failedFetch = await probe(`/pages/${pageId}/probe/extract`);
    expect(failedFetch.status).toBe(200);
    expect(failedFetch.json).toMatchObject({ ok: false, reason: "timeout" });
    expect(extract).not.toHaveBeenCalled();

    extract.mockResolvedValueOnce({ ok: false, reason: "malformed_html" });
    const failedExtraction = await probe(`/pages/${pageId}/probe/extract`);
    expect(failedExtraction.json).toMatchObject({
      extracted: false,
      reason: "malformed_html",
    });
  });
});

// FILE: api/src/cpu-probe-routes.ts
// TEMPORARY (CPU spike): owner-only routes that run one stage of a page check, so the CPU time of each stage can be read
// from the request logs. Remove this file, its test, and its mount in owner-routes.ts when the spike is finished.
import { Hono } from "hono";
import { collectPage } from "./collection";
import {
  createRobotsCache,
  getPageToCheck,
  getSnapshotContent,
  listRecentSnapshots,
} from "./monitoring-store";
import type { AppEnv } from "./owner-auth";
import { extractPage } from "./page-extraction";
import { incrementCounter, readCounter, utcDay } from "./usage-limits";

// noop: routing and authentication only. page: one page lookup. reads: the reads of an unchanged check. content: the
// stored text of the baseline. writes: four counter updates, like the writes of an unchanged check. fetch: the full
// fetch (DNS, robots.txt, page). fetch250: the same with a 250 KB read cap. fetch_identity: the same, asking for
// uncompressed responses. layout: the fetch plus where the main element sits in the HTML. extract: fetch plus
// extraction. extract2: fetch plus two extractions of the same HTML. Every download-based stage downloads by itself, so
// differences of a millisecond or two between stages are within the noise.
export const PROBE_STAGES = [
  "noop",
  "page",
  "reads",
  "content",
  "writes",
  "fetch",
  "fetch250",
  "fetch_identity",
  "layout",
  "extract",
  "extract2",
] as const;
type ProbeStage = (typeof PROBE_STAGES)[number];

const SNAPSHOTS_LISTED = 8;
const WRITES_PER_PROBE = 4;
const SMALL_READ_CAP = 250_000;

function withoutCompression(init?: RequestInit): RequestInit {
  const headers = new Headers(init?.headers);
  headers.set("accept-encoding", "identity");
  return { ...init, headers };
}

export const probeRoutes = new Hono<AppEnv>();

probeRoutes.post("/pages/:id/probe/:stage", async (c) => {
  const stage = PROBE_STAGES.find(
    (candidate): candidate is ProbeStage => candidate === c.req.param("stage"),
  );
  if (stage === undefined)
    return c.json({ error: "invalid_stage", stages: PROBE_STAGES }, 400);
  if (stage === "noop") return c.json({ stage });

  const idText = c.req.param("id");
  const id = /^\d{1,12}$/.test(idText) ? Number(idText) : 0;
  if (id <= 0) return c.json({ error: "invalid_id" }, 400);
  const db = c.env.DB_PRIVATE;
  const page = await getPageToCheck(db, id);
  if (!page) return c.json({ error: "not_found" }, 404);
  if (stage === "page") return c.json({ stage });

  switch (stage) {
    case "reads": {
      const day = utcDay(new Date());
      const [domainFetches, recent] = await Promise.all([
        readCounter(db, day, `domain:${new URL(page.url).hostname}`, "fetches"),
        listRecentSnapshots(db, id, SNAPSHOTS_LISTED),
      ]);
      return c.json({ stage, domainFetches, recentSnapshots: recent.length });
    }
    case "content": {
      if (page.baselineSnapshotId === null)
        return c.json({ error: "no_baseline" }, 409);
      const content = await getSnapshotContent(db, page.baselineSnapshotId);
      if (!content) return c.json({ error: "no_baseline" }, 409);
      return c.json({
        stage,
        paragraphs: content.paragraphs.length,
        textChars: content.paragraphs.reduce(
          (sum, paragraph) => sum + paragraph.length,
          0,
        ),
      });
    }
    case "writes": {
      const day = utcDay(new Date());
      for (let write = 0; write < WRITES_PER_PROBE; write += 1)
        await incrementCounter(db, day, "probe", "writes", 1);
      return c.json({ stage, writes: WRITES_PER_PROBE });
    }
    case "fetch":
    case "fetch250":
    case "fetch_identity":
    case "layout":
    case "extract":
    case "extract2": {
      const identity = stage === "fetch_identity";
      const collected = await collectPage(page.url, {
        // The wrapper calls the global fetch without a receiver object, which the Workers runtime requires.
        fetch: (input, init) =>
          fetch(input, identity ? withoutCompression(init) : init),
        robots: createRobotsCache(db),
        ...(stage === "fetch250" ? { maxBytes: SMALL_READ_CAP } : {}),
      });
      if (!collected.ok)
        return c.json({ stage, ok: false, reason: collected.reason });
      const fetched = collected.page;
      const facts = {
        stage,
        ok: true,
        status: fetched.status,
        bytesRead: fetched.bytesRead,
        fetchTruncated: fetched.truncated,
        redirects: fetched.redirects.length,
      };
      if (stage === "layout")
        return c.json({
          ...facts,
          htmlChars: fetched.html.length,
          mainStart: fetched.html.search(/<main[\s>]/i),
          mainEnd: fetched.html.search(/<\/main\s*>/i),
        });
      if (stage !== "extract" && stage !== "extract2") return c.json(facts);

      const extraction = await extractPage(fetched.html, fetched.finalUrl);
      if (!extraction.ok)
        return c.json({
          ...facts,
          extracted: false,
          reason: extraction.reason,
        });
      const second =
        stage === "extract2"
          ? await extractPage(fetched.html, fetched.finalUrl)
          : null;
      const content = extraction.page;
      return c.json({
        ...facts,
        extracted: true,
        regionSource: content.regionSource,
        regionTruncated: content.regionTruncated,
        paragraphs: content.paragraphs.length,
        headings: content.headings.length,
        links: content.links.length,
        ...(second?.ok
          ? { sameHash: second.page.contentHash === content.contentHash }
          : {}),
      });
    }
  }
});

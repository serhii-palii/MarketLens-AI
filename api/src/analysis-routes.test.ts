// FILE: api/src/analysis-routes.test.ts
// Tests for the owner routes that run and read AI analyses, with a scripted model.
import { beforeEach, describe, expect, it } from "vitest";
import { app } from "./api-routes";
import { createSessionToken } from "./owner-auth";
import { createTestDatabase, noAi, type TestDatabase } from "./test-database";

const SESSION_SECRET = "b2".repeat(32);
const BEFORE = "Pro plan: $59 per user per month, billed annually.";
const AFTER = "Pro plan: $69 per user per month, billed annually.";

let testDb: TestDatabase;
let env: Env;
let cookie: string;
let calls: { model: string; messages: { role: string; content: string }[] }[];
let replies: unknown[];

const finalReply = (overrides: Record<string, unknown> = {}) => ({
  response: JSON.stringify({
    action: "final",
    finding: {
      significant: true,
      category: "pricing",
      title: "Pro plan price increased",
      observed_change: "The Pro plan price changed from $59 to $69.",
      interpretation: "A price increase.",
      potential_impact: "Buyers may compare alternatives.",
      priority: "high",
      confidence: 0.8,
      uncertainty: "Unknown whether it applies everywhere.",
      evidence: [
        { source: "before", quote: BEFORE },
        { source: "after", quote: AFTER },
      ],
      ...overrides,
    },
  }),
  usage: { prompt_tokens: 900, completion_tokens: 250 },
});

function seedChange(state = "pending"): void {
  testDb.raw.run("INSERT INTO competitors (name) VALUES ('Acme')");
  testDb.raw.run(
    "INSERT INTO monitored_pages (competitor_id, url, label, category) VALUES (1, 'https://acme.example.com/pricing', 'Pricing', 'marketing')",
  );
  for (const [text, hash] of [
    [BEFORE, "a"],
    [AFTER, "b"],
  ] as const) {
    testDb.raw.run(
      "INSERT INTO snapshots (monitored_page_id, content_hash, final_url, title, main_text, http_status, html_bytes, fetched_at) VALUES (1, ?, 'https://acme.example.com/pricing', 'Pricing', ?, 200, 10, '2026-11-30T10:00:00.000Z')",
      [hash, text],
    );
  }
  testDb.raw.run(
    "INSERT INTO changes (monitored_page_id, from_snapshot_id, to_snapshot_id, change_type, diff_json, significance_score, analysis_state, detected_at) VALUES (1, 1, 2, 'text,numbers', ?, 0.5, ?, '2026-11-30T10:30:00.000Z')",
    [
      JSON.stringify({
        modified: [{ before: BEFORE, after: AFTER }],
        numericChanges: [{ before: BEFORE, after: AFTER }],
      }),
      state,
    ],
  );
}

beforeEach(async () => {
  testDb = createTestDatabase();
  calls = [];
  replies = [finalReply()];
  const ai = {
    run: async (model: string, input: Record<string, unknown>) => {
      calls.push({
        model,
        messages: input["messages"] as { role: string; content: string }[],
      });
      return replies.shift();
    },
  } as unknown as Ai;
  env = {
    DB_PRIVATE: testDb.database,
    DB_DEMO: createTestDatabase().database,
    AI: ai,
    OWNER_ACCESS_KEY: "a1".repeat(32),
    SESSION_SECRET,
  };
  cookie = `ml_session=${await createSessionToken(SESSION_SECRET, new Date())}`;
});

async function call(
  method: string,
  path: string,
  body?: unknown,
  options: { auth?: boolean } = {},
) {
  const headers: Record<string, string> = {};
  if (options.auth !== false) headers["cookie"] = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await app.request(
    `/api/owner${path}`,
    {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env,
  );
  return {
    status: response.status,
    json: (await response.json()) as Record<string, any>,
  };
}

describe("running an analysis", () => {
  it("requires an owner session", async () => {
    seedChange();
    expect(
      (await call("POST", "/changes/1/analyze", {}, { auth: false })).status,
    ).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it("rejects bad input and unknown changes", async () => {
    expect((await call("POST", "/changes/abc/analyze", {})).status).toBe(400);
    expect((await call("POST", "/changes/99/analyze", {})).status).toBe(404);
    seedChange();
    expect(
      (await call("POST", "/changes/1/analyze", { force: "yes" })).status,
    ).toBe(400);
    expect(
      (await call("POST", "/changes/1/analyze", { other: true })).status,
    ).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("analyzes a pending change with the default model and stores the result", async () => {
    seedChange();
    const result = await call("POST", "/changes/1/analyze", {});

    expect(result.status).toBe(200);
    expect(result.json["result"]).toMatchObject({
      status: "completed",
      title: "Pro plan price increased",
      category: "pricing",
      priority: "high",
    });
    expect(calls[0]?.model).toBe("@cf/openai/gpt-oss-20b");

    const list = await call("GET", "/changes/1/analyses");
    expect(list.json["analyses"]).toMatchObject([
      {
        id: 1,
        status: "succeeded",
        reviewState: "pending",
        title: "Pro plan price increased",
      },
    ]);
    const detail = await call("GET", "/analyses/1");
    expect(detail.json["analysis"].output.finding.category).toBe("pricing");
    expect(detail.json["analysis"].output.provenance.competitor).toBe("Acme");
    expect(detail.json["analysis"].neuronsEstimate).toBeGreaterThan(0);
  });

  it("does not repeat an analysis unless forced, and keeps the earlier one when forced", async () => {
    seedChange();
    await call("POST", "/changes/1/analyze", {});

    const again = await call("POST", "/changes/1/analyze", {});
    expect(again.status).toBe(409);
    expect(again.json).toEqual({
      error: "analysis_not_needed",
      state: "completed",
    });
    expect(calls).toHaveLength(1);

    replies = [finalReply({ title: "Second opinion" })];
    const forced = await call("POST", "/changes/1/analyze", { force: true });
    expect(forced.json["result"]).toMatchObject({
      status: "completed",
      analysisId: 2,
    });
    expect(
      (await call("GET", "/changes/1/analyses")).json["analyses"],
    ).toHaveLength(2);
  });

  it("requires force for a change judged minor", async () => {
    seedChange("skipped");
    expect((await call("POST", "/changes/1/analyze", {})).status).toBe(409);
    expect(
      (await call("POST", "/changes/1/analyze", { force: true })).json[
        "result"
      ],
    ).toMatchObject({ status: "completed" });
  });

  it("allows a retry after a failed analysis", async () => {
    seedChange();
    replies = [{ response: "not json" }, { response: "still not json" }];
    expect(
      (await call("POST", "/changes/1/analyze", {})).json["result"],
    ).toMatchObject({ status: "failed" });
    replies = [finalReply()];
    expect(
      (await call("POST", "/changes/1/analyze", {})).json["result"],
    ).toMatchObject({ status: "completed" });
  });

  it("uses a fresh random marker for every run", async () => {
    seedChange("skipped");
    replies = [finalReply(), finalReply()];
    await call("POST", "/changes/1/analyze", { force: true });
    await call("POST", "/changes/1/analyze", { force: true });
    const marker = (index: number) =>
      /<<<DATA-([a-f0-9]{16})/.exec(
        calls[index]?.messages[0]?.content ?? "",
      )?.[1];
    expect(marker(0)).toBeDefined();
    expect(marker(0)).not.toBe(marker(1));
  });

  it("honors the configured model and budget", async () => {
    seedChange();
    env = { ...env, AI_MODEL: "gpt-oss-120b" };
    await call("POST", "/changes/1/analyze", {});
    expect(calls[0]?.model).toBe("@cf/openai/gpt-oss-120b");

    testDb.raw.run("UPDATE changes SET analysis_state = 'pending'");
    env = { ...env, AI_DAILY_NEURON_CAP: "1" };
    replies = [finalReply()];
    expect(
      (await call("POST", "/changes/1/analyze", {})).json["result"],
    ).toMatchObject({ status: "budget_exhausted" });

    env = { ...env, AI_MODEL: "mystery" };
    expect((await call("POST", "/changes/1/analyze", {})).status).toBe(500);
  });

  it("returns 404 for unknown analyses and requires a session to read them", async () => {
    expect((await call("GET", "/analyses/99")).status).toBe(404);
    expect((await call("GET", "/changes/99/analyses")).status).toBe(404);
    expect(
      (await call("GET", "/analyses/1", undefined, { auth: false })).status,
    ).toBe(401);
  });

  it("does not need the model for routes that only read", async () => {
    env = { ...env, AI: noAi };
    seedChange();
    expect((await call("GET", "/changes/1")).status).toBe(200);
  });
});

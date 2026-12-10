// FILE: api/src/test-database.ts
// Test helper that exposes an in-memory SQLite database through the subset of the D1 interface the API uses.
import initSqlJs, {
  type Database as SqlJsDatabase,
  type SqlValue,
} from "sql.js";
import migration0001 from "../migrations/0001_initial_schema.sql?raw";
import migration0002 from "../migrations/0002_domain_policies.sql?raw";
import migration0003 from "../migrations/0003_change_confirmation.sql?raw";
import migration0004 from "../migrations/0004_review_rules.sql?raw";

// Applied in order, like the real migration runner.
export const MIGRATIONS = [
  migration0001,
  migration0002,
  migration0003,
  migration0004,
];

const SQL = await initSqlJs();

function toSqlValue(value: unknown): SqlValue {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" || typeof value === "string") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  return String(value);
}

class TestStatement {
  private readonly db: SqlJsDatabase;
  private readonly sql: string;
  private readonly values: SqlValue[];

  constructor(db: SqlJsDatabase, sql: string, values: SqlValue[] = []) {
    this.db = db;
    this.sql = sql;
    this.values = values;
  }

  bind(...values: unknown[]): TestStatement {
    return new TestStatement(this.db, this.sql, values.map(toSqlValue));
  }

  private rows(): Record<string, SqlValue>[] {
    const statement = this.db.prepare(this.sql, this.values);
    const result: Record<string, SqlValue>[] = [];
    while (statement.step()) result.push(statement.getAsObject());
    statement.free();
    return result;
  }

  async first<T = Record<string, unknown>>(column?: string): Promise<T | null> {
    const row = this.rows()[0];
    if (!row) return null;
    return (column ? row[column] : row) as T;
  }

  async all<T = Record<string, unknown>>() {
    return { results: this.rows() as T[], success: true, meta: {} };
  }

  async run() {
    this.db.run(this.sql, this.values);
    const lastRowId = Number(
      this.db.exec("SELECT last_insert_rowid()")[0]?.values[0]?.[0] ?? 0,
    );
    return {
      success: true,
      meta: { changes: this.db.getRowsModified(), last_row_id: lastRowId },
    };
  }
}

// Stand-in for the AI binding in tests that never reach the model.
export const noAi = {
  run: async () => {
    throw new Error("AI is not available in this test.");
  },
} as unknown as Ai;

export interface TestDatabase {
  database: D1Database;
  raw: SqlJsDatabase;
}

// The cast is limited to this helper; only prepare, bind, first, all, run, and batch are implemented.
export function createTestDatabase(): TestDatabase {
  const raw = new SQL.Database();
  raw.run("PRAGMA foreign_keys = ON");
  for (const migration of MIGRATIONS) raw.exec(migration);
  const database = {
    prepare: (sql: string) => new TestStatement(raw, sql),
    batch: async (statements: TestStatement[]) =>
      Promise.all(statements.map((statement) => statement.run())),
  } as unknown as D1Database;
  return { database, raw };
}

export interface SeedAnalysisOptions {
  // Adds the analysis to an existing change (a re-analysis) instead of creating a competitor, page, and change.
  changeId?: number;
  status?: "succeeded" | "failed" | "invalid_output";
  significant?: boolean;
  priority?: "low" | "medium" | "high";
  category?: string;
  title?: string;
  // Stored output of a succeeded analysis; defaults to a finding that carries only the significance flag.
  output?: Record<string, unknown>;
  // Properties of the change that is created (ignored when changeId is given).
  score?: number;
  changeType?: string;
  changeState?: "pending" | "skipped" | "completed" | "failed";
}

export interface SeededAnalysis {
  competitorId: number;
  pageId: number;
  changeId: number;
  analysisId: number;
}

let seedCounter = 0;

function lastInsertId(raw: SqlJsDatabase): number {
  return Number(raw.exec("SELECT last_insert_rowid()")[0]?.values[0]?.[0] ?? 0);
}

// Inserts a competitor, a page, two snapshots, a change, and one analysis with plain SQL, so tests of review rules
// do not depend on the collection or analysis code.
export function seedAnalysis(
  raw: SqlJsDatabase,
  options: SeedAnalysisOptions = {},
): SeededAnalysis {
  let competitorId = 0;
  let pageId = 0;
  let changeId = options.changeId ?? 0;
  if (changeId === 0) {
    seedCounter += 1;
    raw.run("INSERT INTO competitors (name) VALUES (?)", [
      `Competitor ${seedCounter}`,
    ]);
    competitorId = lastInsertId(raw);
    raw.run(
      "INSERT INTO monitored_pages (competitor_id, url, category) VALUES (?, ?, 'product')",
      [competitorId, `https://example${seedCounter}.test/pricing`],
    );
    pageId = lastInsertId(raw);
    const snapshotIds: number[] = [];
    for (const hash of ["before", "after"]) {
      raw.run(
        "INSERT INTO snapshots (monitored_page_id, content_hash, final_url, main_text, http_status, html_bytes, fetched_at) " +
          "VALUES (?, ?, 'https://example.test/', 'text', 200, 100, '2026-12-01T00:00:00.000Z')",
        [pageId, `${hash}-${seedCounter}`],
      );
      snapshotIds.push(lastInsertId(raw));
    }
    raw.run(
      "INSERT INTO changes (monitored_page_id, from_snapshot_id, to_snapshot_id, change_type, diff_json, significance_score, analysis_state) " +
        "VALUES (?, ?, ?, ?, '{}', ?, ?)",
      [
        pageId,
        snapshotIds[0] ?? null,
        snapshotIds[1] ?? null,
        options.changeType ?? "text",
        options.score ?? 0.6,
        options.changeState ?? "pending",
      ],
    );
    changeId = lastInsertId(raw);
  } else {
    const row = raw.exec(
      "SELECT c.monitored_page_id, p.competitor_id FROM changes c JOIN monitored_pages p ON p.id = c.monitored_page_id WHERE c.id = " +
        String(changeId),
    )[0]?.values[0];
    pageId = Number(row?.[0] ?? 0);
    competitorId = Number(row?.[1] ?? 0);
  }
  const status = options.status ?? "succeeded";
  const output =
    status === "succeeded"
      ? JSON.stringify(
          options.output ?? {
            finding: { significant: options.significant ?? true },
          },
        )
      : null;
  raw.run(
    "INSERT INTO ai_analyses (change_id, status, model, prompt_version, title, category, priority, confidence, output_json) " +
      "VALUES (?, ?, 'test-model', 'analysis-v1', ?, ?, ?, 0.8, ?)",
    [
      changeId,
      status,
      status === "succeeded" ? (options.title ?? "Pricing page changed") : null,
      status === "succeeded" ? (options.category ?? "pricing") : null,
      status === "succeeded" ? (options.priority ?? "medium") : null,
      output,
    ],
  );
  return { competitorId, pageId, changeId, analysisId: lastInsertId(raw) };
}

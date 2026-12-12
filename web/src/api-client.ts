// FILE: web/src/api-client.ts
// Typed helpers for calling the backend API. Every response is checked at runtime, because the API is an external boundary.

export type DatabaseStatus = "ok" | "unavailable";

export interface HealthResponse {
  status: "ok" | "degraded";
  databases: { private: DatabaseStatus; demo: DatabaseStatus };
  timestamp: string;
}

export interface ReviewCounts {
  pending: number;
  approved: number;
  rejected: number;
  needs_review: number;
}

export interface ScheduleStatus {
  enabled: boolean;
  windowHours: number;
  scheduledRuns: {
    total: number;
    succeeded: number;
    partial: number;
    failed: number;
    running: number;
    abandoned: number;
  };
  errorReasons: { reason: string; count: number }[];
  lastScheduledRunAt: string | null;
  duePages: number;
  pendingAnalyses: number;
  analysesInWindow: number;
  pagesWithRepeatedFailures: { pageId: number; consecutiveFailures: number }[];
}

// An error answer from the API: the HTTP status and the machine-readable code, if the body has one.
export class ApiError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(status: number, code: string | null) {
    super(code ?? `HTTP ${status}`);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function hasNumbers(value: Record<string, unknown>, keys: string[]): boolean {
  return keys.every((key) => isNumber(value[key]));
}

function isDatabaseStatus(value: unknown): value is DatabaseStatus {
  return value === "ok" || value === "unavailable";
}

function isHealthResponse(value: unknown): value is HealthResponse {
  if (!isRecord(value)) return false;
  const databases = value["databases"];
  return (
    (value["status"] === "ok" || value["status"] === "degraded") &&
    isRecord(databases) &&
    isDatabaseStatus(databases["private"]) &&
    isDatabaseStatus(databases["demo"]) &&
    typeof value["timestamp"] === "string"
  );
}

function isReviewCounts(value: unknown): value is ReviewCounts {
  return (
    isRecord(value) &&
    hasNumbers(value, ["pending", "approved", "rejected", "needs_review"])
  );
}

function isScheduleStatus(value: unknown): value is ScheduleStatus {
  if (!isRecord(value)) return false;
  const runs = value["scheduledRuns"];
  const reasons = value["errorReasons"];
  const failing = value["pagesWithRepeatedFailures"];
  const lastRun = value["lastScheduledRunAt"];
  return (
    typeof value["enabled"] === "boolean" &&
    hasNumbers(value, [
      "windowHours",
      "duePages",
      "pendingAnalyses",
      "analysesInWindow",
    ]) &&
    isRecord(runs) &&
    hasNumbers(runs, [
      "total",
      "succeeded",
      "partial",
      "failed",
      "running",
      "abandoned",
    ]) &&
    Array.isArray(reasons) &&
    reasons.every(
      (item) =>
        isRecord(item) &&
        typeof item["reason"] === "string" &&
        isNumber(item["count"]),
    ) &&
    (lastRun === null || typeof lastRun === "string") &&
    Array.isArray(failing) &&
    failing.every(
      (item) =>
        isRecord(item) && hasNumbers(item, ["pageId", "consecutiveFailures"]),
    )
  );
}

interface CallOptions {
  method?: string;
  body?: unknown;
  signal?: AbortSignal | undefined;
}

async function call(
  path: string,
  options: CallOptions = {},
): Promise<{ ok: boolean; status: number; body: unknown }> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(path, {
    method: options.method ?? "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal ?? null,
  });
  const body: unknown = await response.json().catch(() => null);
  return { ok: response.ok, status: response.status, body };
}

function errorCode(body: unknown): string | null {
  return isRecord(body) && typeof body["error"] === "string"
    ? body["error"]
    : null;
}

async function getChecked<T>(
  path: string,
  guard: (value: unknown) => value is T,
  signal?: AbortSignal,
): Promise<T> {
  const result = await call(path, { signal });
  if (!result.ok) throw new ApiError(result.status, errorCode(result.body));
  if (!guard(result.body))
    throw new Error("The API returned an unexpected response.");
  return result.body;
}

// A degraded API still answers with a valid payload (HTTP 503), so the body is parsed either way.
export async function fetchHealth(
  signal?: AbortSignal,
): Promise<HealthResponse> {
  const result = await call("/api/health", { signal });
  if (!isHealthResponse(result.body))
    throw new Error("The API returned an unexpected response.");
  return result.body;
}

export async function fetchSession(signal?: AbortSignal): Promise<boolean> {
  const body = await getChecked(
    "/api/auth/session",
    (value): value is { authenticated: boolean } =>
      isRecord(value) && typeof value["authenticated"] === "boolean",
    signal,
  );
  return body.authenticated;
}

// Signs in with the owner key. The API sets the session cookie; wrong keys and rate limits throw an ApiError.
export async function login(accessKey: string): Promise<void> {
  const result = await call("/api/auth/login", {
    method: "POST",
    body: { accessKey },
  });
  if (!result.ok) throw new ApiError(result.status, errorCode(result.body));
}

export async function logout(): Promise<void> {
  await call("/api/auth/logout", { method: "POST", body: {} });
}

export async function fetchReviewCounts(
  signal?: AbortSignal,
): Promise<ReviewCounts> {
  const body = await getChecked(
    "/api/owner/review/summary",
    (value): value is { counts: ReviewCounts } =>
      isRecord(value) && isReviewCounts(value["counts"]),
    signal,
  );
  return body.counts;
}

export async function fetchScheduleStatus(
  hours = 48,
  signal?: AbortSignal,
): Promise<ScheduleStatus> {
  const body = await getChecked(
    `/api/owner/schedule/status?hours=${hours}`,
    (value): value is { status: ScheduleStatus } =>
      isRecord(value) && isScheduleStatus(value["status"]),
    signal,
  );
  return body.status;
}

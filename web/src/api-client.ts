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
  // Messages of the validation problems the API listed, if any.
  readonly issues: string[];

  constructor(status: number, code: string | null, issues: string[] = []) {
    super(code ?? `HTTP ${status}`);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.issues = issues;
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

function errorIssues(body: unknown): string[] {
  const issues = isRecord(body) ? body["issues"] : null;
  if (!Array.isArray(issues)) return [];
  return issues.flatMap((issue) =>
    isRecord(issue) && typeof issue["message"] === "string"
      ? [issue["message"]]
      : [],
  );
}

function toApiError(result: { status: number; body: unknown }): ApiError {
  return new ApiError(
    result.status,
    errorCode(result.body),
    errorIssues(result.body),
  );
}

async function getChecked<T>(
  path: string,
  guard: (value: unknown) => value is T,
  signal?: AbortSignal,
): Promise<T> {
  const result = await call(path, { signal });
  if (!result.ok) throw toApiError(result);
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
  if (!result.ok) throw toApiError(result);
}

export async function logout(): Promise<void> {
  await call("/api/auth/logout", { method: "POST", body: {} });
}

export async function fetchReviewCounts(
  signal?: AbortSignal,
  options: { includeMinor?: boolean } = {},
): Promise<ReviewCounts> {
  const query = options.includeMinor ? "?includeMinor=true" : "";
  const body = await getChecked(
    `/api/owner/review/summary${query}`,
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

export const REVIEW_STATES = [
  "pending",
  "needs_review",
  "approved",
  "rejected",
] as const;
export type ReviewState = (typeof REVIEW_STATES)[number];

function isReviewState(value: unknown): value is ReviewState {
  return REVIEW_STATES.some((state) => state === value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function hasStrings(value: Record<string, unknown>, keys: string[]): boolean {
  return keys.every((key) => typeof value[key] === "string");
}

export interface ReviewQueueItem {
  analysisId: number;
  changeId: number;
  pageId: number;
  pageUrl: string;
  pageLabel: string;
  competitorId: number;
  competitorName: string;
  title: string | null;
  category: string | null;
  priority: string | null;
  confidence: number | null;
  significant: boolean;
  superseded: boolean;
  reviewState: ReviewState;
  reviewNote: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

export interface ReviewQueuePage {
  items: ReviewQueueItem[];
  nextCursor: number | null;
}

function isReviewQueueItem(value: unknown): value is ReviewQueueItem {
  return (
    isRecord(value) &&
    hasNumbers(value, ["analysisId", "changeId", "pageId", "competitorId"]) &&
    hasStrings(value, [
      "pageUrl",
      "pageLabel",
      "competitorName",
      "createdAt",
    ]) &&
    isNullableString(value["title"]) &&
    isNullableString(value["category"]) &&
    isNullableString(value["priority"]) &&
    (value["confidence"] === null || isNumber(value["confidence"])) &&
    typeof value["significant"] === "boolean" &&
    typeof value["superseded"] === "boolean" &&
    isReviewState(value["reviewState"]) &&
    isNullableString(value["reviewNote"]) &&
    isNullableString(value["reviewedAt"])
  );
}

export interface ReviewQueueOptions {
  state?: ReviewState;
  includeMinor?: boolean;
  // Keyset paging: only findings with an id below this value.
  before?: number | null;
  limit?: number;
}

export async function fetchReviewQueue(
  options: ReviewQueueOptions = {},
  signal?: AbortSignal,
): Promise<ReviewQueuePage> {
  const query = new URLSearchParams();
  if (options.state) query.set("state", options.state);
  if (options.includeMinor) query.set("includeMinor", "true");
  if (options.limit !== undefined) query.set("limit", String(options.limit));
  if (options.before !== undefined && options.before !== null)
    query.set("before", String(options.before));
  const text = query.toString();
  const body = await getChecked(
    `/api/owner/analyses${text ? `?${text}` : ""}`,
    (
      value,
    ): value is { analyses: ReviewQueueItem[]; nextCursor: number | null } =>
      isRecord(value) &&
      Array.isArray(value["analyses"]) &&
      value["analyses"].every(isReviewQueueItem) &&
      (value["nextCursor"] === null || isNumber(value["nextCursor"])),
    signal,
  );
  return { items: body.analyses, nextCursor: body.nextCursor };
}

export interface Evidence {
  source: "before" | "after";
  quote: string;
}

export interface Finding {
  significant: boolean;
  category: string;
  title: string;
  observed_change: string;
  interpretation: string;
  potential_impact: string;
  priority: string;
  confidence: number;
  uncertainty: string;
  evidence: Evidence[];
}

export interface Provenance {
  competitor: string;
  page: { label: string; url: string; category: string };
  detectedAt: string;
  analyzedAt: string;
  model: string;
  promptVersion: string;
  deterministic: { types: string[]; score: number };
  injectionSuspected: boolean;
}

export interface AnalysisDetail {
  id: number;
  changeId: number;
  status: string;
  title: string | null;
  category: string | null;
  priority: string | null;
  confidence: number | null;
  reviewState: ReviewState;
  createdAt: string;
  error: string | null;
  // Null when the analysis did not succeed or its stored output cannot be read.
  finding: Finding | null;
  provenance: Provenance | null;
}

function parseEvidence(value: unknown): Evidence | null {
  if (!isRecord(value)) return null;
  const source = value["source"];
  const quote = value["quote"];
  return (source === "before" || source === "after") &&
    typeof quote === "string"
    ? { source, quote }
    : null;
}

function parseFinding(value: unknown): Finding | null {
  if (!isRecord(value) || !Array.isArray(value["evidence"])) return null;
  const evidence = value["evidence"].map(parseEvidence);
  const significant = value["significant"];
  const category = value["category"];
  const title = value["title"];
  const observed = value["observed_change"];
  const interpretation = value["interpretation"];
  const impact = value["potential_impact"];
  const priority = value["priority"];
  const uncertainty = value["uncertainty"];
  const confidence = value["confidence"];
  if (
    typeof significant !== "boolean" ||
    typeof category !== "string" ||
    typeof title !== "string" ||
    typeof observed !== "string" ||
    typeof interpretation !== "string" ||
    typeof impact !== "string" ||
    typeof priority !== "string" ||
    typeof uncertainty !== "string" ||
    !isNumber(confidence) ||
    evidence.some((item) => item === null)
  )
    return null;
  return {
    significant,
    category,
    title,
    observed_change: observed,
    interpretation,
    potential_impact: impact,
    priority,
    confidence,
    uncertainty,
    evidence: evidence.flatMap((item) => (item ? [item] : [])),
  };
}

function parseProvenance(value: unknown): Provenance | null {
  if (!isRecord(value)) return null;
  const page = value["page"];
  const deterministic = value["deterministic"];
  const flags = value["flags"];
  if (
    typeof value["competitor"] !== "string" ||
    !isRecord(page) ||
    !hasStrings(page, ["label", "url", "category"]) ||
    !hasStrings(value, [
      "detectedAt",
      "analyzedAt",
      "model",
      "promptVersion",
    ]) ||
    !isRecord(deterministic) ||
    !Array.isArray(deterministic["types"]) ||
    !deterministic["types"].every((type) => typeof type === "string") ||
    !isNumber(deterministic["score"]) ||
    !isRecord(flags) ||
    typeof flags["injectionSuspected"] !== "boolean"
  )
    return null;
  return {
    competitor: value["competitor"],
    page: {
      label: String(page["label"]),
      url: String(page["url"]),
      category: String(page["category"]),
    },
    detectedAt: String(value["detectedAt"]),
    analyzedAt: String(value["analyzedAt"]),
    model: String(value["model"]),
    promptVersion: String(value["promptVersion"]),
    deterministic: {
      types: deterministic["types"].map(String),
      score: deterministic["score"],
    },
    injectionSuspected: flags["injectionSuspected"],
  };
}

export async function fetchAnalysisDetail(
  analysisId: number,
  signal?: AbortSignal,
): Promise<AnalysisDetail> {
  const body = await getChecked(
    `/api/owner/analyses/${analysisId}`,
    (value): value is { analysis: Record<string, unknown> } =>
      isRecord(value) &&
      isRecord(value["analysis"]) &&
      hasNumbers(value["analysis"], ["id", "changeId"]) &&
      hasStrings(value["analysis"], ["status", "createdAt"]) &&
      isReviewState(value["analysis"]["reviewState"]) &&
      isNullableString(value["analysis"]["title"]) &&
      isNullableString(value["analysis"]["category"]) &&
      isNullableString(value["analysis"]["priority"]) &&
      isNullableString(value["analysis"]["error"]),
    signal,
  );
  const analysis = body.analysis;
  const output = analysis["output"];
  const confidence = analysis["confidence"];
  const reviewState = analysis["reviewState"];
  return {
    id: Number(analysis["id"]),
    changeId: Number(analysis["changeId"]),
    status: String(analysis["status"]),
    title: typeof analysis["title"] === "string" ? analysis["title"] : null,
    category:
      typeof analysis["category"] === "string" ? analysis["category"] : null,
    priority:
      typeof analysis["priority"] === "string" ? analysis["priority"] : null,
    confidence: isNumber(confidence) ? confidence : null,
    reviewState: isReviewState(reviewState) ? reviewState : "pending",
    createdAt: String(analysis["createdAt"]),
    error: typeof analysis["error"] === "string" ? analysis["error"] : null,
    finding: isRecord(output) ? parseFinding(output["finding"]) : null,
    provenance: isRecord(output) ? parseProvenance(output["provenance"]) : null,
  };
}

export interface ReviewAction {
  id: number;
  analysisId: number;
  state: ReviewState;
  note: string;
  createdAt: string;
}

function isReviewAction(value: unknown): value is ReviewAction {
  return (
    isRecord(value) &&
    hasNumbers(value, ["id", "analysisId"]) &&
    isReviewState(value["state"]) &&
    hasStrings(value, ["note", "createdAt"])
  );
}

export interface ReviewHistory {
  reviewState: ReviewState;
  // Oldest first.
  reviews: ReviewAction[];
}

export async function fetchReviewHistory(
  analysisId: number,
  signal?: AbortSignal,
): Promise<ReviewHistory> {
  return getChecked(
    `/api/owner/analyses/${analysisId}/reviews`,
    (value): value is ReviewHistory =>
      isRecord(value) &&
      isReviewState(value["reviewState"]) &&
      Array.isArray(value["reviews"]) &&
      value["reviews"].every(isReviewAction),
    signal,
  );
}

// Appends a review action. A refused action throws an ApiError whose code says why (no_change, not_reviewable, ...).
export async function postReview(
  analysisId: number,
  state: ReviewState,
  note: string,
): Promise<{ review: ReviewAction; reviewState: ReviewState }> {
  const result = await call(`/api/owner/analyses/${analysisId}/review`, {
    method: "POST",
    body: { state, note },
  });
  if (!result.ok) throw toApiError(result);
  const body = result.body;
  if (
    !isRecord(body) ||
    !isReviewAction(body["review"]) ||
    !isReviewState(body["reviewState"])
  )
    throw new Error("The API returned an unexpected response.");
  return { review: body["review"], reviewState: body["reviewState"] };
}

export interface Competitor {
  id: number;
  name: string;
  websiteUrl: string | null;
  notes: string;
  isActive: boolean;
  pageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface MonitoredPage {
  id: number;
  competitorId: number;
  url: string;
  label: string;
  category: string;
  checkIntervalHours: number;
  isActive: boolean;
  nextCheckAt: string | null;
  lastCheckedAt: string | null;
  lastHttpStatus: number | null;
  consecutiveFailures: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

function isCompetitor(value: unknown): value is Competitor {
  return (
    isRecord(value) &&
    hasNumbers(value, ["id", "pageCount"]) &&
    hasStrings(value, ["name", "notes", "createdAt", "updatedAt"]) &&
    isNullableString(value["websiteUrl"]) &&
    typeof value["isActive"] === "boolean"
  );
}

function isMonitoredPage(value: unknown): value is MonitoredPage {
  return (
    isRecord(value) &&
    hasNumbers(value, [
      "id",
      "competitorId",
      "checkIntervalHours",
      "consecutiveFailures",
    ]) &&
    hasStrings(value, ["url", "label", "category", "createdAt", "updatedAt"]) &&
    typeof value["isActive"] === "boolean" &&
    isNullableString(value["nextCheckAt"]) &&
    isNullableString(value["lastCheckedAt"]) &&
    (value["lastHttpStatus"] === null || isNumber(value["lastHttpStatus"])) &&
    isNullableString(value["lastError"])
  );
}

export async function fetchCompetitors(
  signal?: AbortSignal,
): Promise<Competitor[]> {
  const body = await getChecked(
    "/api/owner/competitors",
    (value): value is { competitors: Competitor[] } =>
      isRecord(value) &&
      Array.isArray(value["competitors"]) &&
      value["competitors"].every(isCompetitor),
    signal,
  );
  return body.competitors;
}

export async function fetchPages(
  competitorId: number,
  signal?: AbortSignal,
): Promise<MonitoredPage[]> {
  const body = await getChecked(
    `/api/owner/competitors/${competitorId}/pages`,
    (value): value is { pages: MonitoredPage[] } =>
      isRecord(value) &&
      Array.isArray(value["pages"]) &&
      value["pages"].every(isMonitoredPage),
    signal,
  );
  return body.pages;
}

// Sends a change and returns the stored record. A refused change throws an ApiError (duplicate_name, duplicate_url, or
// invalid_request with the validation messages in `issues`).
async function save<T>(
  path: string,
  method: "POST" | "PATCH",
  body: unknown,
  key: string,
  guard: (value: unknown) => value is T,
): Promise<T> {
  const result = await call(path, { method, body });
  if (!result.ok) throw toApiError(result);
  const record = isRecord(result.body) ? result.body[key] : null;
  if (!guard(record))
    throw new Error("The API returned an unexpected response.");
  return record;
}

export interface CompetitorInput {
  name: string;
  websiteUrl?: string | null;
  notes?: string;
}

export interface CompetitorChanges extends CompetitorInput {
  isActive?: boolean;
}

export interface PageInput {
  url: string;
  label?: string;
  category: string;
  checkIntervalHours?: number;
}

export interface PageChanges {
  label?: string;
  category?: string;
  checkIntervalHours?: number;
  isActive?: boolean;
}

export function createCompetitor(input: CompetitorInput): Promise<Competitor> {
  return save(
    "/api/owner/competitors",
    "POST",
    input,
    "competitor",
    isCompetitor,
  );
}

// Only the listed fields change; the others keep their values.
export function updateCompetitor(
  id: number,
  changes: Partial<CompetitorChanges>,
): Promise<Competitor> {
  return save(
    `/api/owner/competitors/${id}`,
    "PATCH",
    changes,
    "competitor",
    isCompetitor,
  );
}

export function createPage(
  competitorId: number,
  input: PageInput,
): Promise<MonitoredPage> {
  return save(
    `/api/owner/competitors/${competitorId}/pages`,
    "POST",
    input,
    "page",
    isMonitoredPage,
  );
}

// The address of a page cannot change; a different address is a different page.
export function updatePage(
  id: number,
  changes: PageChanges,
): Promise<MonitoredPage> {
  return save(
    `/api/owner/pages/${id}`,
    "PATCH",
    changes,
    "page",
    isMonitoredPage,
  );
}

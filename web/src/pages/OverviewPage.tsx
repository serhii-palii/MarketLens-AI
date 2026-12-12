// FILE: web/src/pages/OverviewPage.tsx
// Overview of the workspace: review queue counts, scheduled monitoring status, and the backend connection.
import {
  CircleCheck,
  CircleX,
  LoaderCircle,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  ApiError,
  fetchHealth,
  fetchReviewCounts,
  fetchScheduleStatus,
  type HealthResponse,
  type ReviewCounts,
  type ScheduleStatus,
} from "../api-client";
import { useAuth } from "../auth";

type Load<T> =
  | { kind: "loading" }
  | { kind: "ready"; value: T }
  | { kind: "error"; message: string };

// "5 minutes ago" style text for a past timestamp; future or unreadable values read as "just now" or "unknown".
export function formatAgo(timestamp: string, now: Date): string {
  const then = new Date(timestamp).getTime();
  if (Number.isNaN(then)) return "unknown";
  const minutes = Math.max(0, Math.floor((now.getTime() - then) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60)
    return `${minutes} ${minutes === 1 ? "minute" : "minutes"} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

// Runs one request, reports its state, and signs the user out when the API says the session has ended.
function useLoad<T>(
  load: (signal: AbortSignal) => Promise<T>,
  reloadKey: number,
): Load<T> {
  const { expire } = useAuth();
  const [state, setState] = useState<Load<T>>({ kind: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    setState({ kind: "loading" });
    load(controller.signal)
      .then((value) => setState({ kind: "ready", value }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) {
          expire();
          return;
        }
        setState({
          kind: "error",
          message: error instanceof Error ? error.message : "Unknown error.",
        });
      });
    return () => controller.abort();
    // The loader functions are stable module functions; only a manual reload restarts the request.
  }, [reloadKey]);

  return state;
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  const id = `card-${title.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}`;
  return (
    <section
      aria-labelledby={id}
      className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
    >
      <h2 id={id} className="text-sm font-semibold">
        {title}
      </h2>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Stat({
  label,
  value,
  tone = "normal",
}: {
  label: string;
  value: ReactNode;
  tone?: "normal" | "warning";
}) {
  return (
    <div>
      <dt className="text-xs text-slate-600 dark:text-slate-400">{label}</dt>
      <dd
        className={`text-2xl font-semibold ${tone === "warning" ? "text-amber-700 dark:text-amber-400" : ""}`}
      >
        {value}
      </dd>
    </div>
  );
}

function Waiting() {
  return (
    <p
      className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400"
      role="status"
    >
      <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
      Loading
    </p>
  );
}

function Failed({ what, message }: { what: string; message: string }) {
  return (
    <p className="text-sm text-red-700 dark:text-red-400" role="alert">
      Could not load {what}: {message}
    </p>
  );
}

function ReviewCard({ state }: { state: Load<ReviewCounts> }) {
  return (
    <Card title="Review queue">
      {state.kind === "loading" && <Waiting />}
      {state.kind === "error" && (
        <Failed what="the review counts" message={state.message} />
      )}
      {state.kind === "ready" && (
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Stat label="Pending" value={state.value.pending} />
          <Stat label="Needs review" value={state.value.needs_review} />
          <Stat label="Approved" value={state.value.approved} />
          <Stat label="Rejected" value={state.value.rejected} />
        </dl>
      )}
    </Card>
  );
}

function ScheduleCard({ state }: { state: Load<ScheduleStatus> }) {
  return (
    <Card title="Scheduled monitoring">
      {state.kind === "loading" && <Waiting />}
      {state.kind === "error" && (
        <Failed what="the schedule status" message={state.message} />
      )}
      {state.kind === "ready" && <ScheduleDetails status={state.value} />}
    </Card>
  );
}

function ScheduleDetails({ status }: { status: ScheduleStatus }) {
  const runs = status.scheduledRuns;
  return (
    <div>
      <p className="text-sm">
        {status.enabled ? (
          <span className="font-medium text-emerald-700 dark:text-emerald-400">
            Switched on
          </span>
        ) : (
          <span className="font-medium text-slate-600 dark:text-slate-400">
            Switched off
          </span>
        )}
        {" · "}
        <span className="text-slate-600 dark:text-slate-400">
          {status.lastScheduledRunAt
            ? `last run ${formatAgo(status.lastScheduledRunAt, new Date())}`
            : "no scheduled run yet"}
        </span>
      </p>
      {!status.enabled && (
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Scheduled monitoring is switched off, so pages are only checked when
          you ask.
        </p>
      )}
      <dl className="mt-3 grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Stat label={`Runs, last ${status.windowHours} h`} value={runs.total} />
        <Stat label="Failed" value={runs.failed} />
        <Stat label="Pages due" value={status.duePages} />
        <Stat label="Waiting for analysis" value={status.pendingAnalyses} />
      </dl>
      {runs.abandoned > 0 && (
        <p
          className="mt-3 flex items-start gap-2 text-sm text-amber-800 dark:text-amber-300"
          role="alert"
        >
          <TriangleAlert
            size={16}
            className="mt-0.5 shrink-0"
            aria-hidden="true"
          />
          {runs.abandoned} {runs.abandoned === 1 ? "run was" : "runs were"} cut
          off before finishing, for example by a resource limit.
        </p>
      )}
      {status.pagesWithRepeatedFailures.length > 0 && (
        <ul className="mt-3 list-disc pl-5 text-sm text-slate-700 dark:text-slate-300">
          {status.pagesWithRepeatedFailures.map((page) => (
            <li key={page.pageId}>
              Page #{page.pageId} failed {page.consecutiveFailures} times in a
              row
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function StatusRow({ label, ok }: { label: string; ok: boolean }) {
  const Icon = ok ? CircleCheck : CircleX;
  return (
    <li className="flex items-center justify-between py-2">
      <span className="text-sm">{label}</span>
      <span
        className={`flex items-center gap-1.5 text-sm font-medium ${ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400"}`}
      >
        <Icon size={16} aria-hidden="true" />
        {ok ? "Connected" : "Unavailable"}
      </span>
    </li>
  );
}

function ConnectionCard({ state }: { state: Load<HealthResponse> }) {
  return (
    <Card title="Backend connection">
      {state.kind === "loading" && <Waiting />}
      {state.kind === "error" && (
        <Failed what="the connection status" message={state.message} />
      )}
      {state.kind === "ready" && (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          <StatusRow label="API" ok />
          <StatusRow
            label="Private database"
            ok={state.value.databases.private === "ok"}
          />
          <StatusRow
            label="Demo database"
            ok={state.value.databases.demo === "ok"}
          />
        </ul>
      )}
    </Card>
  );
}

export function OverviewPage() {
  const [reloadKey, setReloadKey] = useState(0);
  const counts = useLoad(fetchReviewCounts, reloadKey);
  const loadSchedule = useCallback(
    (signal: AbortSignal) => fetchScheduleStatus(48, signal),
    [],
  );
  const schedule = useLoad(loadSchedule, reloadKey);
  const health = useLoad(fetchHealth, reloadKey);

  return (
    <div>
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Overview</h1>
        <button
          type="button"
          onClick={() => setReloadKey((key) => key + 1)}
          className="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm text-indigo-700 hover:bg-indigo-50 focus-visible:outline-2 focus-visible:outline-indigo-600 dark:text-indigo-300 dark:hover:bg-slate-800"
        >
          <RefreshCw size={14} aria-hidden="true" />
          Refresh
        </button>
      </div>
      <div className="mt-4 grid gap-4">
        <ReviewCard state={counts} />
        <ScheduleCard state={schedule} />
        <ConnectionCard state={health} />
      </div>
    </div>
  );
}

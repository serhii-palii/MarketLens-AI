// FILE: web/src/pages/OverviewPage.tsx
// Overview of the workspace: review queue counts, scheduled monitoring status, and the backend connection.
import {
  CircleCheck,
  CircleX,
  LoaderCircle,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import {
  fetchHealth,
  fetchReviewCounts,
  fetchScheduleStatus,
  type HealthResponse,
  type ReviewCounts,
  type ScheduleStatus,
} from "../api-client";
import { Card, Failed, Waiting } from "../components/ui";
import { formatAgo } from "../format";
import { useLoad, type Load } from "../useLoad";

function Stat({
  label,
  value,
  tone = "normal",
  to,
}: {
  label: string;
  value: ReactNode;
  tone?: "normal" | "warning";
  to?: string;
}) {
  return (
    <div>
      <dt className="text-xs text-muted">
        {to ? (
          <Link
            to={to}
            className="text-accent-text hover:underline focus-visible:outline-2 focus-visible:outline-accent"
          >
            {label}
          </Link>
        ) : (
          label
        )}
      </dt>
      <dd
        className={`text-2xl font-semibold ${tone === "warning" ? "text-warning" : ""}`}
      >
        {value}
      </dd>
    </div>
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
          <Stat
            label="Pending"
            value={state.value.pending}
            to="/review?state=pending"
          />
          <Stat
            label="Needs review"
            value={state.value.needs_review}
            to="/review?state=needs_review"
          />
          <Stat
            label="Approved"
            value={state.value.approved}
            to="/review?state=approved"
          />
          <Stat
            label="Rejected"
            value={state.value.rejected}
            to="/review?state=rejected"
          />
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
          <span className="font-medium text-success">Switched on</span>
        ) : (
          <span className="font-medium text-muted">Switched off</span>
        )}
        {" · "}
        <span className="text-muted">
          {status.lastScheduledRunAt
            ? `last run ${formatAgo(status.lastScheduledRunAt, new Date())}`
            : "no scheduled run yet"}
        </span>
      </p>
      {!status.enabled && (
        <p className="mt-1 text-sm text-muted">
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
          className="mt-3 flex items-start gap-2 text-sm text-warning"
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
      {status.errorReasons.length > 0 && (
        <p className="mt-3 text-sm text-muted">
          Failure reasons:{" "}
          {status.errorReasons
            .map((item) => `${item.reason} ×${item.count}`)
            .join(", ")}
        </p>
      )}
      {status.pagesWithRepeatedFailures.length > 0 && (
        <ul className="mt-3 list-disc pl-5 text-sm text-fg">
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
        className={`flex items-center gap-1.5 text-sm font-medium ${ok ? "text-success" : "text-danger"}`}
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
        <ul className="divide-y divide-divider">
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
  const counts = useLoad(fetchReviewCounts, [reloadKey]);
  const schedule = useLoad(
    (signal) => fetchScheduleStatus(48, signal),
    [reloadKey],
  );
  const health = useLoad(fetchHealth, [reloadKey]);

  return (
    <div>
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Overview</h1>
        <button
          type="button"
          onClick={() => setReloadKey((key) => key + 1)}
          className="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm text-accent-text hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent"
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

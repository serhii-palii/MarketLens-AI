// FILE: web/src/pages/ReviewListPage.tsx
// The review queue: findings filtered by review state, newest first, with counts per state.
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import {
  ApiError,
  REVIEW_STATES,
  fetchReviewCounts,
  fetchReviewQueue,
  type ReviewQueueItem,
  type ReviewState,
} from "../api-client";
import { useAuth } from "../auth";
import { Failed, Pill, Waiting, priorityTone } from "../components/ui";
import { STATE_LABELS, capitalize, formatAgo } from "../format";
import { useLoad } from "../useLoad";

function readState(value: string | null): ReviewState {
  return REVIEW_STATES.find((state) => state === value) ?? "pending";
}

function searchFor(state: ReviewState, includeMinor: boolean): URLSearchParams {
  const query = new URLSearchParams({ state });
  if (includeMinor) query.set("minor", "1");
  return query;
}

function QueueRow({ item }: { item: ReviewQueueItem }) {
  return (
    <li>
      <Link
        to={`/review/${item.analysisId}`}
        className="block px-4 py-3 hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <span className="font-medium">
            {item.title ?? "Untitled finding"}
          </span>
          <span className="flex flex-wrap gap-1.5">
            {item.priority && (
              <Pill tone={priorityTone(item.priority)}>
                {capitalize(item.priority)} priority
              </Pill>
            )}
            {item.category && <Pill>{capitalize(item.category)}</Pill>}
            {!item.significant && <Pill>Not significant</Pill>}
          </span>
        </div>
        <p className="mt-0.5 text-sm text-muted">
          {item.competitorName} · {item.pageLabel || "Untitled page"}
        </p>
        <p className="mt-0.5 text-xs text-muted">
          Analyzed {formatAgo(item.createdAt, new Date())}
          {item.superseded ? " · a newer analysis of this change exists" : ""}
          {item.reviewNote ? ` · note: ${item.reviewNote}` : ""}
        </p>
      </Link>
    </li>
  );
}

function QueueList({
  state,
  includeMinor,
}: {
  state: ReviewState;
  includeMinor: boolean;
}) {
  const { expire } = useAuth();
  const first = useLoad(
    (signal) => fetchReviewQueue({ state, includeMinor }, signal),
    [],
  );
  const [more, setMore] = useState<{
    items: ReviewQueueItem[];
    cursor: number | null;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);

  if (first.kind === "loading") return <Waiting />;
  if (first.kind === "error")
    return <Failed what="the review queue" message={first.message} />;

  const items = [...first.value.items, ...(more?.items ?? [])];
  const cursor = more ? more.cursor : first.value.nextCursor;

  async function loadMore() {
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await fetchReviewQueue({
        state,
        includeMinor,
        before: cursor,
      });
      setMore((previous) => ({
        items: [...(previous?.items ?? []), ...page.items],
        cursor: page.nextCursor,
      }));
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) expire();
      else
        setMoreError(error instanceof Error ? error.message : "Unknown error.");
    } finally {
      setLoadingMore(false);
    }
  }

  if (items.length === 0)
    return (
      <p className="rounded-lg border border-line bg-surface p-4 text-sm text-muted">
        No {STATE_LABELS[state].toLowerCase()} findings
        {includeMinor ? "." : " (findings judged not significant are hidden)."}
      </p>
    );

  return (
    <div>
      <ul className="divide-y divide-divider rounded-lg border border-line bg-surface">
        {items.map((item) => (
          <QueueRow key={item.analysisId} item={item} />
        ))}
      </ul>
      {moreError && <Failed what="more findings" message={moreError} />}
      {cursor !== null && (
        <button
          type="button"
          onClick={() => void loadMore()}
          disabled={loadingMore}
          className="mt-3 rounded-md px-3 py-1.5 text-sm text-accent-text hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-60"
        >
          {loadingMore ? "Loading" : "Load more"}
        </button>
      )}
    </div>
  );
}

export function ReviewListPage() {
  const [params, setParams] = useSearchParams();
  const state = readState(params.get("state"));
  const includeMinor = params.get("minor") === "1";
  const [reloadKey, setReloadKey] = useState(0);
  const counts = useLoad(
    (signal) => fetchReviewCounts(signal, { includeMinor }),
    [includeMinor, reloadKey],
  );

  return (
    <div>
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Review queue</h1>
        <button
          type="button"
          onClick={() => setReloadKey((key) => key + 1)}
          className="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm text-accent-text hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent"
        >
          <RefreshCw size={14} aria-hidden="true" />
          Refresh
        </button>
      </div>

      <nav aria-label="Review states" className="mt-4 flex flex-wrap gap-1">
        {REVIEW_STATES.map((candidate) => {
          const active = candidate === state;
          return (
            <Link
              key={candidate}
              to={`/review?${searchFor(candidate, includeMinor).toString()}`}
              aria-current={active ? "page" : undefined}
              className={`rounded-md px-3 py-1.5 text-sm font-medium focus-visible:outline-2 focus-visible:outline-accent ${
                active
                  ? "bg-accent-soft text-accent-text"
                  : "text-muted hover:bg-hover"
              }`}
            >
              {STATE_LABELS[candidate]}
              {counts.kind === "ready" && (
                <>
                  {" "}
                  <span className="font-normal">{counts.value[candidate]}</span>
                </>
              )}
            </Link>
          );
        })}
      </nav>

      <label className="mt-3 flex items-center gap-2 text-sm text-muted">
        <input
          type="checkbox"
          checked={includeMinor}
          onChange={(event) =>
            setParams(searchFor(state, event.target.checked))
          }
        />
        Include findings judged not significant
      </label>

      <div className="mt-4">
        <QueueList
          key={`${state}-${includeMinor}-${reloadKey}`}
          state={state}
          includeMinor={includeMinor}
        />
      </div>
    </div>
  );
}

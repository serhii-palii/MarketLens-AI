// FILE: web/src/pages/CompetitorsPage.tsx
// Competitors and the pages monitored for each: add, edit, pause and resume.
import {
  Building2,
  Clock,
  ExternalLink,
  Globe,
  Pause,
  Pencil,
  Play,
  Plus,
  Tag,
  TriangleAlert,
} from "lucide-react";
import { useState } from "react";
import {
  ApiError,
  createCompetitor,
  createPage,
  fetchCompetitors,
  fetchPages,
  updateCompetitor,
  updatePage,
  type Competitor,
  type MonitoredPage,
} from "../api-client";
import { useAuth } from "../auth";
import {
  CATEGORY_LABELS,
  CompetitorForm,
  PageForm,
  describeSaveError,
} from "../components/SiteForms";
import { Failed, IconButton, Pill, Waiting } from "../components/ui";
import { displayUrl, formatAgo, formatInterval } from "../format";
import { useLoad } from "../useLoad";

// A page counts as failing after this many checks in a row that did not work.
const FAILING_AFTER = 3;

function isWebAddress(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

// "(http_error, HTTP 403)": why the last check failed, when the page recorded a reason.
function failureDetail(page: MonitoredPage): string {
  if (!page.lastError) return "";
  const status = page.lastHttpStatus ? `, HTTP ${page.lastHttpStatus}` : "";
  return ` (${page.lastError}${status})`;
}

function useChange(onChanged: () => void) {
  const { expire } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(change: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await change();
      onChanged();
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) expire();
      else setError(describeSaveError(caught));
    } finally {
      setBusy(false);
    }
  }
  return { error, busy, run };
}

function PageRow({
  page,
  onChanged,
}: {
  page: MonitoredPage;
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const change = useChange(onChanged);
  const name = page.label || displayUrl(page.url);

  if (editing)
    return (
      <li className="py-2">
        <PageForm
          initial={page}
          onCancel={() => setEditing(false)}
          onSubmit={async (values) => {
            await updatePage(page.id, values);
            setEditing(false);
            onChanged();
          }}
        />
      </li>
    );

  return (
    <li className="py-2">
      <div className="flex items-start gap-2">
        <Globe
          size={14}
          className="mt-1 shrink-0 text-muted"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
            <span className="break-words">{name}</span>
            {!page.isActive && <Pill>Paused</Pill>}
          </p>
          {page.label && (
            <p className="break-all text-xs text-muted">
              {displayUrl(page.url)}
            </p>
          )}
          <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted">
            <span className="inline-flex items-center gap-1">
              <Tag size={12} aria-hidden="true" />
              {CATEGORY_LABELS[page.category] ?? page.category}
            </span>
            <span className="inline-flex items-center gap-1">
              <Clock size={12} aria-hidden="true" />
              Checked {formatInterval(page.checkIntervalHours)}
            </span>
            <span>
              {page.lastCheckedAt
                ? `Last check ${formatAgo(page.lastCheckedAt, new Date())}`
                : "Not checked yet"}
            </span>
          </p>
          {page.consecutiveFailures >= FAILING_AFTER && (
            <p className="mt-0.5 inline-flex items-center gap-1 text-xs text-warning">
              <TriangleAlert size={12} aria-hidden="true" />
              Failing: {page.consecutiveFailures} checks in a row
              {failureDetail(page)}
            </p>
          )}
          {change.error && (
            <p role="alert" className="mt-1 text-xs text-danger">
              {change.error}
            </p>
          )}
        </div>
        <div className="flex shrink-0 gap-0.5">
          <IconButton
            label={`Edit page ${name}`}
            onClick={() => setEditing(true)}
            disabled={change.busy}
          >
            <Pencil size={14} aria-hidden="true" />
          </IconButton>
          <IconButton
            label={`${page.isActive ? "Pause" : "Resume"} page ${name}`}
            onClick={() =>
              void change.run(() =>
                updatePage(page.id, { isActive: !page.isActive }),
              )
            }
            disabled={change.busy}
          >
            {page.isActive ? (
              <Pause size={14} aria-hidden="true" />
            ) : (
              <Play size={14} aria-hidden="true" />
            )}
          </IconButton>
        </div>
      </div>
    </li>
  );
}

function CompetitorSection({
  competitor,
  reloadKey,
  onChanged,
}: {
  competitor: Competitor;
  reloadKey: number;
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [addingPage, setAddingPage] = useState(false);
  const change = useChange(onChanged);
  const pages = useLoad(
    (signal) => fetchPages(competitor.id, signal),
    [competitor.id, reloadKey],
  );
  const headingId = `competitor-${competitor.id}`;

  return (
    <section
      aria-labelledby={headingId}
      className="rounded-lg border border-line bg-surface p-4"
    >
      {editing ? (
        <CompetitorForm
          initial={competitor}
          onCancel={() => setEditing(false)}
          onSubmit={async (values) => {
            await updateCompetitor(competitor.id, values);
            setEditing(false);
            onChanged();
          }}
        />
      ) : (
        <div className="flex items-start gap-3">
          <Building2
            size={18}
            className="mt-0.5 shrink-0 text-muted"
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1">
            <h2
              id={headingId}
              className="flex flex-wrap items-center gap-2 font-semibold"
            >
              {competitor.name}
              {!competitor.isActive && <Pill>Paused</Pill>}
            </h2>
            {competitor.websiteUrl && (
              <p className="text-xs">
                {isWebAddress(competitor.websiteUrl) ? (
                  <a
                    href={competitor.websiteUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-accent-text hover:underline focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    {displayUrl(competitor.websiteUrl)}
                    <ExternalLink size={11} aria-hidden="true" />
                  </a>
                ) : (
                  <span className="text-muted">{competitor.websiteUrl}</span>
                )}
              </p>
            )}
            {competitor.notes && (
              <p className="mt-1 whitespace-pre-line text-sm text-muted">
                {competitor.notes}
              </p>
            )}
            {change.error && (
              <p role="alert" className="mt-1 text-xs text-danger">
                {change.error}
              </p>
            )}
          </div>
          <div className="flex shrink-0 gap-0.5">
            <IconButton
              label={`Edit ${competitor.name}`}
              onClick={() => setEditing(true)}
              disabled={change.busy}
            >
              <Pencil size={15} aria-hidden="true" />
            </IconButton>
            <IconButton
              label={`${competitor.isActive ? "Pause" : "Resume"} ${competitor.name}`}
              onClick={() =>
                void change.run(() =>
                  updateCompetitor(competitor.id, {
                    isActive: !competitor.isActive,
                  }),
                )
              }
              disabled={change.busy}
            >
              {competitor.isActive ? (
                <Pause size={15} aria-hidden="true" />
              ) : (
                <Play size={15} aria-hidden="true" />
              )}
            </IconButton>
          </div>
        </div>
      )}

      <div className="ml-2 mt-3 border-l border-line pl-4">
        {pages.kind === "loading" && <Waiting />}
        {pages.kind === "error" && (
          <Failed what="the pages" message={pages.message} />
        )}
        {pages.kind === "ready" && (
          <ul className="divide-y divide-divider">
            {pages.value.map((page) => (
              <PageRow key={page.id} page={page} onChanged={onChanged} />
            ))}
            {pages.value.length === 0 && !addingPage && (
              <li className="py-2 text-sm text-muted">No pages yet.</li>
            )}
            {addingPage && (
              <li className="py-3">
                <PageForm
                  onCancel={() => setAddingPage(false)}
                  onSubmit={async (values) => {
                    await createPage(competitor.id, {
                      url: values.url ?? "",
                      category: values.category ?? "marketing",
                      ...(values.label === undefined
                        ? {}
                        : { label: values.label }),
                      ...(values.checkIntervalHours === undefined
                        ? {}
                        : { checkIntervalHours: values.checkIntervalHours }),
                    });
                    setAddingPage(false);
                    onChanged();
                  }}
                />
              </li>
            )}
          </ul>
        )}
        {!addingPage && (
          <button
            type="button"
            onClick={() => setAddingPage(true)}
            className="mt-2 inline-flex items-center gap-1 text-sm text-accent-text hover:underline focus-visible:outline-2 focus-visible:outline-accent"
          >
            <Plus size={14} aria-hidden="true" />
            Add page
          </button>
        )}
      </div>
    </section>
  );
}

export function CompetitorsPage() {
  const [reloadKey, setReloadKey] = useState(0);
  const [adding, setAdding] = useState(false);
  const competitors = useLoad(fetchCompetitors, [reloadKey]);
  const reload = () => setReloadKey((key) => key + 1);

  const pageCount =
    competitors.kind === "ready"
      ? competitors.value.reduce((sum, item) => sum + item.pageCount, 0)
      : 0;

  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Competitors</h1>
          {competitors.kind === "ready" && (
            <p className="text-sm text-muted">
              {competitors.value.length}{" "}
              {competitors.value.length === 1 ? "competitor" : "competitors"} ·{" "}
              {pageCount} {pageCount === 1 ? "page" : "pages"} monitored
            </p>
          )}
        </div>
        {!adding && (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-on-accent hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <Plus size={14} aria-hidden="true" />
            Add competitor
          </button>
        )}
      </div>

      {adding && (
        <div className="mt-4 rounded-lg border border-line bg-surface p-4">
          <CompetitorForm
            onCancel={() => setAdding(false)}
            onSubmit={async (values) => {
              await createCompetitor({ name: values.name ?? "", ...values });
              setAdding(false);
              reload();
            }}
          />
        </div>
      )}

      <div className="mt-4 space-y-4">
        {competitors.kind === "loading" && <Waiting />}
        {competitors.kind === "error" && (
          <Failed what="the competitors" message={competitors.message} />
        )}
        {competitors.kind === "ready" &&
          competitors.value.length === 0 &&
          !adding && (
            <p className="rounded-lg border border-line bg-surface p-4 text-sm text-muted">
              No competitors yet. Add one to start monitoring its pages.
            </p>
          )}
        {competitors.kind === "ready" &&
          competitors.value.map((competitor) => (
            <CompetitorSection
              key={competitor.id}
              competitor={competitor}
              reloadKey={reloadKey}
              onChanged={reload}
            />
          ))}
      </div>
    </div>
  );
}

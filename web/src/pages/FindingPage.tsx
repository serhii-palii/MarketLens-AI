// FILE: web/src/pages/FindingPage.tsx
// One finding: what changed, the evidence, where it came from, its review history, and the form to record a decision.
import { ArrowLeft, TriangleAlert } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import {
  ApiError,
  fetchAnalysisDetail,
  fetchReviewHistory,
  postReview,
  type AnalysisDetail,
  type ReviewHistory,
  type ReviewState,
} from "../api-client";
import { useAuth } from "../auth";
import {
  Card,
  Failed,
  Pill,
  Waiting,
  priorityTone,
  stateTone,
} from "../components/ui";
import { STATE_LABELS, capitalize, formatAgo, formatPercent } from "../format";
import { useLoad, type Load } from "../useLoad";

// Keep in step with MIN_REJECTION_NOTE_LENGTH in api/src/schemas.ts.
const MIN_REJECTION_NOTE = 5;
const MAX_NOTE = 5000;

const CHOICES: { state: ReviewState; label: string }[] = [
  { state: "approved", label: "Approve" },
  { state: "rejected", label: "Reject" },
  { state: "needs_review", label: "Needs review" },
  { state: "pending", label: "Reopen as pending" },
];

function When({ timestamp }: { timestamp: string }) {
  return (
    <time dateTime={timestamp} title={new Date(timestamp).toLocaleString()}>
      {formatAgo(timestamp, new Date())}
    </time>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">
        {title}
      </h3>
      <div className="mt-1 text-sm whitespace-pre-line">{children}</div>
    </div>
  );
}

function describeReviewError(error: unknown, decision: ReviewState): string {
  if (error instanceof ApiError) {
    if (error.status === 409 && error.code === "no_change")
      return `Already ${STATE_LABELS[decision].toLowerCase()}. Add a note to save it as an annotation.`;
    if (error.status === 409)
      return "This analysis did not succeed, so it cannot be reviewed.";
    if (error.status === 404) return "This finding no longer exists.";
    if (error.status === 400)
      return error.issues[0] ?? "The decision was not accepted.";
  }
  return "Could not save the decision. Try again.";
}

function ReviewForm({
  analysisId,
  current,
  onSaved,
}: {
  analysisId: number;
  current: ReviewState;
  onSaved: () => void;
}) {
  const { expire } = useAuth();
  const [decision, setDecision] = useState<ReviewState | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (decision === null || busy) return;
    const trimmed = note.trim();
    if (decision === "rejected" && trimmed.length < MIN_REJECTION_NOTE) {
      setError(
        `A rejection needs a reason of at least ${MIN_REJECTION_NOTE} characters.`,
      );
      return;
    }
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await postReview(analysisId, decision, trimmed);
      setDecision(null);
      setNote("");
      setSaved(true);
      onSaved();
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) expire();
      else setError(describeReviewError(caught, decision));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)}>
      <fieldset disabled={busy} className="min-w-0">
        <legend className="text-sm font-medium">Decision</legend>
        <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
          {CHOICES.filter(
            (choice) => !(choice.state === "pending" && current === "pending"),
          ).map((choice) => (
            <label
              key={choice.state}
              className="flex items-center gap-2 text-sm"
            >
              <input
                type="radio"
                name="decision"
                value={choice.state}
                checked={decision === choice.state}
                onChange={() => {
                  setDecision(choice.state);
                  setError(null);
                  setSaved(false);
                }}
              />
              {choice.label}
            </label>
          ))}
        </div>
        <label htmlFor="review-note" className="mt-4 block text-sm font-medium">
          Note
        </label>
        <p className="text-xs text-muted">
          Optional, but a rejection needs a reason. Choosing the current
          decision with a note saves an annotation.
        </p>
        <textarea
          id="review-note"
          rows={3}
          maxLength={MAX_NOTE}
          value={note}
          onChange={(event) => {
            setNote(event.target.value);
            setSaved(false);
          }}
          className="mt-1 w-full rounded-md border border-field-line bg-field px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-accent"
        />
        <div role="alert" className="min-h-5 pt-1 text-sm text-danger">
          {error}
        </div>
        <div className="mt-2 flex items-center gap-3">
          <button
            type="submit"
            disabled={decision === null || busy}
            className="rounded-md bg-accent px-3 py-2 text-sm font-medium text-on-accent hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60"
          >
            {busy ? "Saving" : "Save decision"}
          </button>
          {saved && (
            <span role="status" className="text-sm text-success">
              Decision saved.
            </span>
          )}
        </div>
      </fieldset>
    </form>
  );
}

function HistoryList({ history }: { history: Load<ReviewHistory> }) {
  if (history.kind === "loading") return <Waiting />;
  if (history.kind === "error")
    return <Failed what="the review history" message={history.message} />;
  if (history.value.reviews.length === 0)
    return <p className="text-sm text-muted">No review decisions yet.</p>;
  return (
    <ol className="space-y-3">
      {history.value.reviews.map((action) => (
        <li key={action.id} className="text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Pill tone={stateTone(action.state)}>
              {STATE_LABELS[action.state]}
            </Pill>
            <span className="text-xs text-muted">
              <When timestamp={action.createdAt} />
            </span>
          </div>
          {action.note && (
            <p className="mt-1 whitespace-pre-line">{action.note}</p>
          )}
        </li>
      ))}
    </ol>
  );
}

function FindingView({
  detail,
  history,
  onSaved,
}: {
  detail: AnalysisDetail;
  history: Load<ReviewHistory>;
  onSaved: () => void;
}) {
  const { finding, provenance } = detail;
  const canReview = detail.status === "succeeded";
  const pageUrl = provenance?.page.url ?? "";
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">
          {finding?.title ?? detail.title ?? "Untitled finding"}
        </h1>
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Pill tone={stateTone(detail.reviewState)}>
            {STATE_LABELS[detail.reviewState]}
          </Pill>
          {detail.priority && (
            <Pill tone={priorityTone(detail.priority)}>
              {capitalize(detail.priority)} priority
            </Pill>
          )}
          {detail.category && <Pill>{capitalize(detail.category)}</Pill>}
          <Pill>Confidence {formatPercent(detail.confidence)}</Pill>
          {finding && !finding.significant && (
            <Pill>Judged not significant</Pill>
          )}
        </div>
      </div>

      {provenance?.injectionSuspected && (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-line bg-surface p-3 text-sm text-warning"
        >
          <TriangleAlert
            size={16}
            className="mt-0.5 shrink-0"
            aria-hidden="true"
          />
          Instruction-like text was found in the page. Check this finding
          against the live page before approving it.
        </p>
      )}

      <Card title="Finding">
        {finding ? (
          <div className="space-y-4">
            <Section title="What changed">{finding.observed_change}</Section>
            <Section title="Interpretation">{finding.interpretation}</Section>
            <Section title="Potential impact">
              {finding.potential_impact}
            </Section>
            <Section title="Uncertainty">{finding.uncertainty}</Section>
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">
                Evidence
              </h3>
              {finding.evidence.length === 0 ? (
                <p className="mt-1 text-sm text-muted">
                  No quotes were recorded.
                </p>
              ) : (
                <ul className="mt-1 space-y-2">
                  {finding.evidence.map((item, index) => (
                    <li key={index}>
                      <blockquote className="border-l-2 border-line pl-3 text-sm">
                        <span className="mr-2 text-xs font-semibold uppercase text-muted">
                          {item.source === "before" ? "Before" : "After"}
                        </span>
                        {item.quote}
                      </blockquote>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted">
            {canReview
              ? "The stored output of this analysis cannot be read."
              : `This analysis did not succeed${detail.error ? `: ${detail.error}` : "."}`}
          </p>
        )}
      </Card>

      {provenance && (
        <Card title="Where it came from">
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-muted">Competitor</dt>
              <dd>{provenance.competitor}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Page</dt>
              <dd>
                {/^https?:\/\//i.test(pageUrl) ? (
                  <a
                    href={pageUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-accent-text hover:underline focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    {provenance.page.label || pageUrl}
                  </a>
                ) : (
                  provenance.page.label
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Change detected</dt>
              <dd>
                <When timestamp={provenance.detectedAt} />
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Analyzed</dt>
              <dd>
                <When timestamp={provenance.analyzedAt} />
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">What changed on the page</dt>
              <dd>
                {provenance.deterministic.types.join(", ") || "n/a"} (score{" "}
                {provenance.deterministic.score})
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Analysis</dt>
              <dd>
                {provenance.model}, prompt {provenance.promptVersion}
              </dd>
            </div>
          </dl>
        </Card>
      )}

      <Card title="Review history">
        <HistoryList history={history} />
      </Card>

      {canReview ? (
        <Card title="Your decision">
          <ReviewForm
            analysisId={detail.id}
            current={detail.reviewState}
            onSaved={onSaved}
          />
        </Card>
      ) : null}
    </div>
  );
}

function FindingContent({ id }: { id: number }) {
  const [reloadKey, setReloadKey] = useState(0);
  const detail = useLoad(
    (signal) => fetchAnalysisDetail(id, signal),
    [reloadKey],
  );
  const history = useLoad(
    (signal) => fetchReviewHistory(id, signal),
    [reloadKey],
  );

  return (
    <div>
      <Link
        to="/review"
        className="mb-4 inline-flex items-center gap-1.5 text-sm text-accent-text hover:underline focus-visible:outline-2 focus-visible:outline-accent"
      >
        <ArrowLeft size={14} aria-hidden="true" />
        Review queue
      </Link>
      {detail.kind === "loading" && <Waiting />}
      {detail.kind === "error" &&
        (detail.status === 404 ? (
          <p className="text-sm text-muted">This finding does not exist.</p>
        ) : (
          <Failed what="the finding" message={detail.message} />
        ))}
      {detail.kind === "ready" && (
        <FindingView
          detail={detail.value}
          history={history}
          onSaved={() => setReloadKey((key) => key + 1)}
        />
      )}
    </div>
  );
}

export function FindingPage() {
  const { analysisId } = useParams();
  const id = /^[1-9]\d{0,11}$/.test(analysisId ?? "")
    ? Number(analysisId)
    : null;
  if (id === null)
    return (
      <div>
        <h1 className="text-xl font-semibold">Page not found</h1>
        <p className="mt-1 text-sm text-muted">
          There is nothing at this address.
        </p>
      </div>
    );
  return <FindingContent key={id} id={id} />;
}

// FILE: web/src/components/SiteForms.tsx
// Inline forms for adding and editing competitors and monitored pages. Edits send only the fields that changed.
import { Check, Lock, X } from "lucide-react";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import {
  ApiError,
  type Competitor,
  type CompetitorChanges,
  type MonitoredPage,
  type PageChanges,
  type PageInput,
} from "../api-client";
import { useAuth } from "../auth";
import { displayUrl } from "../format";

export const CATEGORY_LABELS: Record<string, string> = {
  marketing: "Marketing",
  product: "Product",
};

const INTERVAL_HOURS = [1, 6, 12, 24, 48, 168];

export function describeSaveError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 409 && error.code === "duplicate_name")
      return "A competitor with this name already exists.";
    if (error.status === 409 && error.code === "duplicate_url")
      return "This page is already monitored.";
    if (error.status === 404)
      return "This item no longer exists. Refresh the page.";
    if (error.status === 400)
      return error.issues[0] ?? "The change was not accepted.";
  }
  return "Could not save. Try again.";
}

const inputClass =
  "mt-1 w-full rounded-md border border-field-line bg-field px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-accent";

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      {hint && <p className="text-xs text-muted">{hint}</p>}
      {children(id)}
    </div>
  );
}

function FormShell({
  label,
  canSubmit,
  validate,
  run,
  onCancel,
  children,
}: {
  label: string;
  canSubmit: boolean;
  validate: () => string | null;
  run: () => Promise<void>;
  onCancel: () => void;
  children: ReactNode;
}) {
  const { expire } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !canSubmit) return;
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await run();
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) expire();
      else setError(describeSaveError(caught));
      setBusy(false);
    }
  }

  return (
    <form
      aria-label={label}
      onSubmit={(event) => void submit(event)}
      className="space-y-3"
    >
      <fieldset disabled={busy} className="min-w-0 space-y-3">
        {children}
      </fieldset>
      <div role="alert" className="min-h-5 text-sm text-danger">
        {error}
      </div>
      <div className="flex items-center gap-2">
        <button
          type="submit"
          disabled={!canSubmit || busy}
          className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-on-accent hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60"
        >
          <Check size={14} aria-hidden="true" />
          {busy ? "Saving" : "Save"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm text-muted hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent"
        >
          <X size={14} aria-hidden="true" />
          Cancel
        </button>
      </div>
    </form>
  );
}

export function CompetitorForm({
  initial,
  onSubmit,
  onCancel,
}: {
  initial?: Competitor;
  // Receives the full values when adding, and only the changed fields when editing.
  onSubmit: (
    values: Partial<CompetitorChanges> & { name?: string },
  ) => Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [website, setWebsite] = useState(initial?.websiteUrl ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");

  const values = {
    name: name.trim(),
    websiteUrl: website.trim() === "" ? null : website.trim(),
    notes: notes.trim(),
  };
  const changes: Partial<CompetitorChanges> = {};
  if (initial) {
    if (values.name !== initial.name) changes.name = values.name;
    if (values.websiteUrl !== initial.websiteUrl)
      changes.websiteUrl = values.websiteUrl;
    if (values.notes !== initial.notes) changes.notes = values.notes;
  }
  const canSubmit = initial
    ? Object.keys(changes).length > 0
    : name.trim() !== "";

  return (
    <FormShell
      label={initial ? `Edit ${initial.name}` : "Add competitor"}
      canSubmit={canSubmit}
      validate={() => (values.name === "" ? "Enter a name." : null)}
      run={() =>
        onSubmit(
          initial
            ? changes
            : {
                name: values.name,
                ...(values.websiteUrl === null
                  ? {}
                  : { websiteUrl: values.websiteUrl }),
                ...(values.notes === "" ? {} : { notes: values.notes }),
              },
        )
      }
      onCancel={onCancel}
    >
      <Field label="Name">
        {(id) => (
          <input
            id={id}
            value={name}
            maxLength={120}
            onChange={(event) => setName(event.target.value)}
            className={inputClass}
          />
        )}
      </Field>
      <Field label="Website" hint="Optional. The company's main address.">
        {(id) => (
          <input
            id={id}
            value={website}
            inputMode="url"
            placeholder="https://example.com"
            onChange={(event) => setWebsite(event.target.value)}
            className={inputClass}
          />
        )}
      </Field>
      <Field
        label="Notes"
        hint="Optional. Shown to the analysis as background about this competitor."
      >
        {(id) => (
          <textarea
            id={id}
            rows={3}
            maxLength={5000}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            className={inputClass}
          />
        )}
      </Field>
    </FormShell>
  );
}

function intervalOptions(current: number): number[] {
  return [...new Set([...INTERVAL_HOURS, current])].sort((a, b) => a - b);
}

function intervalLabel(hours: number): string {
  if (hours === 1) return "Every hour";
  if (hours === 24) return "Every day";
  if (hours === 168) return "Every week";
  return `Every ${hours} hours`;
}

export function PageForm({
  initial,
  onSubmit,
  onCancel,
}: {
  initial?: MonitoredPage;
  // Receives everything when adding (including the address), and only the changed fields when editing.
  onSubmit: (values: PageChanges & { url?: string }) => Promise<void>;
  onCancel: () => void;
}) {
  const [url, setUrl] = useState("");
  const [label, setLabel] = useState(initial?.label ?? "");
  const [category, setCategory] = useState(initial?.category ?? "marketing");
  const [hours, setHours] = useState(initial?.checkIntervalHours ?? 24);

  const changes: PageChanges = {};
  if (initial) {
    if (label.trim() !== initial.label) changes.label = label.trim();
    if (category !== initial.category) changes.category = category;
    if (hours !== initial.checkIntervalHours)
      changes.checkIntervalHours = hours;
  }
  const canSubmit = initial
    ? Object.keys(changes).length > 0
    : url.trim() !== "";

  return (
    <FormShell
      label={
        initial
          ? `Edit page ${initial.label || displayUrl(initial.url)}`
          : "Add page"
      }
      canSubmit={canSubmit}
      validate={() => null}
      run={() =>
        onSubmit(
          initial
            ? changes
            : ({
                url: url.trim(),
                category,
                checkIntervalHours: hours,
                ...(label.trim() === "" ? {} : { label: label.trim() }),
              } satisfies PageInput),
        )
      }
      onCancel={onCancel}
    >
      {initial ? (
        <div>
          <p className="flex items-center gap-1.5 text-sm font-medium">
            <Lock size={13} aria-hidden="true" className="text-muted" />
            Address
          </p>
          <p className="mt-1 break-all text-sm text-muted">{initial.url}</p>
          <p className="text-xs text-muted">
            The address cannot be changed. Add a new page for a different
            address.
          </p>
        </div>
      ) : (
        <Field
          label="Address"
          hint="The full web address of the page to watch."
        >
          {(id) => (
            <input
              id={id}
              value={url}
              inputMode="url"
              placeholder="https://example.com/pricing"
              onChange={(event) => setUrl(event.target.value)}
              className={inputClass}
            />
          )}
        </Field>
      )}
      <Field label="Label" hint="Optional. A short name for this page.">
        {(id) => (
          <input
            id={id}
            value={label}
            maxLength={200}
            onChange={(event) => setLabel(event.target.value)}
            className={inputClass}
          />
        )}
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Category">
          {(id) => (
            <select
              id={id}
              value={category}
              onChange={(event) => setCategory(event.target.value)}
              className={inputClass}
            >
              {Object.entries(CATEGORY_LABELS).map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Check">
          {(id) => (
            <select
              id={id}
              value={hours}
              onChange={(event) => setHours(Number(event.target.value))}
              className={inputClass}
            >
              {intervalOptions(hours).map((option) => (
                <option key={option} value={option}>
                  {intervalLabel(option)}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
    </FormShell>
  );
}

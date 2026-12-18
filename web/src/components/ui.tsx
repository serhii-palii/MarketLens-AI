// FILE: web/src/components/ui.tsx
// Small shared building blocks: cards, loading and error notices, and colored labels.
import { LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";
import type { ReviewState } from "../api-client";

export function Card({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const id = `card-${title.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}`;
  return (
    <section
      aria-labelledby={id}
      className="rounded-lg border border-line bg-surface p-4"
    >
      <h2 id={id} className="text-sm font-semibold">
        {title}
      </h2>
      <div className="mt-3">{children}</div>
    </section>
  );
}

export function Waiting() {
  return (
    <p className="flex items-center gap-2 text-sm text-muted" role="status">
      <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
      Loading
    </p>
  );
}

export function Failed({ what, message }: { what: string; message: string }) {
  return (
    <p className="text-sm text-danger" role="alert">
      Could not load {what}: {message}
    </p>
  );
}

type Tone = "neutral" | "success" | "danger" | "warning";

const TONE_CLASS: Record<Tone, string> = {
  neutral: "text-muted",
  success: "text-success",
  danger: "text-danger",
  warning: "text-warning",
};

export function Pill({
  tone = "neutral",
  children,
}: {
  tone?: Tone;
  children: ReactNode;
}) {
  return (
    <span
      className={`inline-flex items-center rounded-full bg-hover px-2 py-0.5 text-xs font-medium ${TONE_CLASS[tone]}`}
    >
      {children}
    </span>
  );
}

export function stateTone(state: ReviewState): Tone {
  if (state === "approved") return "success";
  if (state === "rejected") return "danger";
  if (state === "needs_review") return "warning";
  return "neutral";
}

export function priorityTone(priority: string): Tone {
  if (priority === "high") return "danger";
  if (priority === "medium") return "warning";
  return "neutral";
}

// A small icon-only button. The label is both the accessible name and the tooltip.
export function IconButton({
  label,
  onClick,
  disabled = false,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50"
    >
      {children}
    </button>
  );
}

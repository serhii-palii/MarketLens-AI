// FILE: web/src/format.ts
// Display helpers: review state labels, relative times, and short text formats.
import type { ReviewState } from "./api-client";

export const STATE_LABELS: Record<ReviewState, string> = {
  pending: "Pending",
  needs_review: "Needs review",
  approved: "Approved",
  rejected: "Rejected",
};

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

export function formatPercent(value: number | null): string {
  return value === null ? "n/a" : `${Math.round(value * 100)}%`;
}

export function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// "daily", "weekly", "every 6 hours", "every 3 days" for a check interval given in hours.
export function formatInterval(hours: number): string {
  if (hours === 1) return "every hour";
  if (hours === 24) return "daily";
  if (hours === 168) return "weekly";
  if (hours > 24 && hours % 24 === 0) return `every ${hours / 24} days`;
  return `every ${hours} hours`;
}

// A short, readable form of an address: host and path without the scheme and a trailing slash.
export function displayUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const path =
      parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/$/, "");
    return `${parsed.hostname}${path}`;
  } catch {
    return url;
  }
}

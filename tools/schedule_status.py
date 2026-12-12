#!/usr/bin/env python3
# FILE: tools/schedule_status.py
# Shows how scheduled monitoring is doing: run outcomes, runs that were cut off, and what is waiting.
# Run: python3 tools/schedule_status.py [--hours 48]
#   The address and the owner key are asked at runtime (the key is typed hidden and never stored). Requests go through
#   curl. Only counts, reason names, and page numbers are printed, so the output is safe to share.
import argparse
import getpass
import sys
from datetime import datetime, timezone

from review import sign_in
from review_check import call, describe


def minutes_since(timestamp):
    try:
        then = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
    except (AttributeError, ValueError):
        return None
    return int((datetime.now(timezone.utc) - then).total_seconds() // 60)


def main():
    parser = argparse.ArgumentParser(description="Show the status of scheduled monitoring.")
    parser.add_argument("--hours", type=int, default=48, help="how many hours back to count runs (1 to 168)")
    args = parser.parse_args()

    base = input("Address of the app [http://localhost:8787]: ").strip() or "http://localhost:8787"
    if not base.startswith(("http://", "https://")):
        print("The address must start with http:// or https://")
        return 1
    base = base.rstrip("/")
    cookie = sign_in(base, getpass.getpass("Owner key (hidden): "))
    if cookie is None:
        return 1

    try:
        status, body, _ = call(base, f"/api/owner/schedule/status?hours={args.hours}", cookie=cookie)
        if status != 200 or not isinstance(body, dict) or "status" not in body:
            print(f"Could not load the status: {describe(status, body)}")
            return 1
        info = body["status"]
        runs = info["scheduledRuns"]
        print(f"Scheduled monitoring, last {info['windowHours']} hours")
        print(f"  switched on: {'yes' if info['enabled'] else 'no'}")
        print(f"  runs: {runs['total']} total, {runs['succeeded']} succeeded, {runs['partial']} partial, "
              f"{runs['failed']} failed, {runs['running']} still running")
        print(f"  cut off before finishing: {runs['abandoned']}"
              + ("   <-- the invocation was stopped, for example by a resource limit" if runs["abandoned"] else ""))
        ago = minutes_since(info.get("lastScheduledRunAt"))
        print(f"  last scheduled run: {'never' if ago is None else f'{ago} minutes ago'}")
        print(f"  waiting: {info['duePages']} page(s) due, {info['pendingAnalyses']} change(s) waiting for analysis")
        print(f"  analyses run in the window: {info['analysesInWindow']}")
        if info["errorReasons"]:
            print("  failure reasons: " + ", ".join(f"{item['reason']} x{item['count']}" for item in info["errorReasons"]))
        if info["pagesWithRepeatedFailures"]:
            print("  pages failing repeatedly: " + ", ".join(
                f"page {item['pageId']} ({item['consecutiveFailures']} in a row)" for item in info["pagesWithRepeatedFailures"]))
        if runs["total"]:
            print(f"\nCut-off share: {100 * runs['abandoned'] / runs['total']:.1f}% of scheduled runs")
        return 0
    finally:
        call(base, "/api/auth/logout", "POST", {}, cookie=cookie)


if __name__ == "__main__":
    sys.exit(main())
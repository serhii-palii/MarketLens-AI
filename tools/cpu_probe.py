#!/usr/bin/env python3
# FILE: tools/cpu_probe.py
# Runs the temporary CPU probe stages against every active page, so their CPU time can be read from the request logs.
# Run: python3 tools/cpu_probe.py [--repeats 3] [--stages noop,page,reads,content,writes,fetch,extract,extract2]
#   The address and the owner key are asked at runtime (the key is typed hidden and never stored). Requests go through
#   curl. Only page numbers, sizes, and counts are printed, so the output is safe to share.
#   The fetch, extract, and extract2 stages download the monitored pages (about 3 downloads per page and round), spread
#   out over time. After the run, export the logs for the printed time window and use tools/summarize_logs.py.
import argparse
import getpass
import sys
import time
from datetime import datetime, timezone

from review import sign_in
from review_check import call, describe

ALL_STAGES = ["noop", "page", "reads", "content", "writes", "fetch", "extract", "extract2"]
NETWORK_STAGES = {"fetch", "extract", "extract2"}
MAX_REPEATS = 5
PAUSE_SECONDS = 0.4


def active_page_ids(base, cookie):
    status, body, _ = call(base, "/api/owner/competitors", cookie=cookie)
    if status != 200 or not isinstance(body, dict):
        print(f"Could not list competitors: {describe(status, body)}")
        sys.exit(1)
    page_ids = []
    for competitor in body.get("competitors", []):
        status, pages, _ = call(base, f"/api/owner/competitors/{competitor['id']}/pages", cookie=cookie)
        if status == 200 and isinstance(pages, dict):
            page_ids += [page["id"] for page in pages.get("pages", []) if page.get("isActive")]
    return page_ids


def main():
    parser = argparse.ArgumentParser(description="Run the CPU probe stages.")
    parser.add_argument("--repeats", type=int, default=3, help=f"rounds to run (1 to {MAX_REPEATS})")
    parser.add_argument("--stages", default=",".join(ALL_STAGES), help="comma-separated stages to run")
    args = parser.parse_args()
    stages = [stage for stage in args.stages.split(",") if stage]
    unknown = [stage for stage in stages if stage not in ALL_STAGES]
    if unknown or not 1 <= args.repeats <= MAX_REPEATS:
        print(f"Use --repeats 1 to {MAX_REPEATS} and stages from: {', '.join(ALL_STAGES)}")
        return 1

    base = input("Address of the app [http://localhost:8787]: ").strip() or "http://localhost:8787"
    if not base.startswith(("http://", "https://")):
        print("The address must start with http:// or https://")
        return 1
    base = base.rstrip("/")
    cookie = sign_in(base, getpass.getpass("Owner key (hidden): "))
    if cookie is None:
        return 1

    try:
        pages = active_page_ids(base, cookie)
        if not pages:
            print("No active pages to probe.")
            return 0
        started = datetime.now(timezone.utc)
        print(f"Probing {len(pages)} active pages, {args.repeats} round(s), stages: {', '.join(stages)}")
        failures = {}
        last_extract = {}
        for _ in range(args.repeats):
            for stage in stages:
                for page_id in (pages[:1] if stage == "noop" else pages):
                    status, body, _ = call(base, f"/api/owner/pages/{page_id}/probe/{stage}", "POST", {}, cookie)
                    problem = None
                    if status != 200 or not isinstance(body, dict):
                        problem = describe(status, body)
                    elif body.get("ok") is False:
                        problem = body.get("reason", "failed")
                    elif body.get("extracted") is False:
                        problem = body.get("reason", "extraction failed")
                    if problem:
                        failures[(stage, problem)] = failures.get((stage, problem), 0) + 1
                    elif stage == "extract":
                        last_extract[page_id] = body
                    if stage in NETWORK_STAGES:
                        time.sleep(PAUSE_SECONDS)
        ended = datetime.now(timezone.utc)

        print(f"\nRun window (UTC): {started:%Y-%m-%d %H:%M:%S} to {ended:%Y-%m-%d %H:%M:%S}")
        if failures:
            print("Stages that did not complete normally (stage, problem, times):")
            for (stage, problem), count in sorted(failures.items()):
                print(f"  {stage:<9} {problem:<28} {count}")
        else:
            print("Every probe request completed normally.")
        if last_extract:
            print("\nWhat extraction saw (last round)")
            print(f"{'page':>4} {'html KB':>8} {'cut at download':>15} {'region':>9} {'region cut':>10} {'paragraphs':>10} {'headings':>8} {'links':>5}")
            for page_id in sorted(last_extract):
                item = last_extract[page_id]
                print(f"{page_id:>4} {item.get('bytesRead', 0) / 1024:>8.0f} {str(item.get('fetchTruncated')):>15} "
                      f"{str(item.get('regionSource')):>9} {str(item.get('regionTruncated')):>10} "
                      f"{item.get('paragraphs', 0):>10} {item.get('headings', 0):>8} {item.get('links', 0):>5}")
        print("\nNext: in the dashboard, export the Observability logs for the window above as CSV, then run")
        print("  python3 tools/summarize_logs.py path/to/export.csv")
        return 0
    finally:
        call(base, "/api/auth/logout", "POST", {}, cookie=cookie)


if __name__ == "__main__":
    sys.exit(main())
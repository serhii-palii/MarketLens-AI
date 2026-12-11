#!/usr/bin/env python3
# FILE: tools/cpu_probe.py
# Runs the temporary CPU probe stages against every active page, so their CPU time can be read from the request logs.
# Run: python3 tools/cpu_probe.py [--repeats 3] [--stages noop,page,reads,content,writes,fetch,extract,extract2]
#      python3 tools/cpu_probe.py --round2     (stages fetch, fetch250, fetch_identity, and layout)
#      python3 tools/cpu_probe.py --validators (checks whether the monitored sites answer "unchanged" to a conditional request)
#   The address and the owner key are asked at runtime (the key is typed hidden and never stored). Requests go through
#   curl. Only page numbers, sizes, and counts are printed, so the output is safe to share.
#   The stages that download pages (fetch, fetch250, fetch_identity, layout, extract, extract2) download each monitored page
#   once per stage and round, spread out over time. After a probe run, export the logs for the printed time window and use
#   tools/summarize_logs.py.
import argparse
import getpass
import subprocess
import sys
import time
from datetime import datetime, timezone

from review import sign_in
from review_check import call, describe

ALL_STAGES = ["noop", "page", "reads", "content", "writes", "fetch", "fetch250", "fetch_identity", "layout", "extract", "extract2"]
DEFAULT_STAGES = ["noop", "page", "reads", "content", "writes", "fetch", "extract", "extract2"]
ROUND2_STAGES = ["fetch", "fetch250", "fetch_identity", "layout"]
NETWORK_STAGES = {"fetch", "fetch250", "fetch_identity", "layout", "extract", "extract2"}
MAX_REPEATS = 5
PAUSE_SECONDS = 0.4
# A page check stops after 25 seconds inside the Worker, so the request limit must be longer than that.
DEFAULT_TIMEOUT_SECONDS = 40


def active_pages(base, cookie):
    status, body, _ = call(base, "/api/owner/competitors", cookie=cookie)
    if status != 200 or not isinstance(body, dict):
        print(f"Could not list competitors: {describe(status, body)}")
        sys.exit(1)
    pages = []
    for competitor in body.get("competitors", []):
        status, listing, _ = call(base, f"/api/owner/competitors/{competitor['id']}/pages", cookie=cookie)
        if status == 200 and isinstance(listing, dict):
            pages += [page for page in listing.get("pages", []) if page.get("isActive")]
    return pages


def fetch_headers(url, extra_headers=()):
    """Downloads a page with curl and returns (status, response headers as a lower-case dict). The body is discarded."""
    command = ["curl", "-s", "-D", "-", "-o", "/dev/null", "--max-time", "25", "-A", "MarketLensBot/0.1",
               "-H", "accept: text/html,application/xhtml+xml;q=0.9,*/*;q=0.1", "-H", "accept-language: en-US,en;q=0.9"]
    for header in extra_headers:
        command += ["-H", header]
    result = subprocess.run(command + [url], capture_output=True, text=True)
    if result.returncode != 0 or not result.stdout:
        return None, {}
    block = result.stdout.replace("\r\n", "\n").strip().split("\n\n")[-1]  # the last response, after any redirects
    lines = block.split("\n")
    try:
        status = int(lines[0].split(" ", 2)[1])
    except (IndexError, ValueError):
        return None, {}
    headers = {line.split(":", 1)[0].strip().lower(): line.split(":", 1)[1].strip() for line in lines[1:] if ":" in line}
    return status, headers


def check_validators(pages):
    """For each page: does it send an ETag or Last-Modified, and does a conditional request get a 304 answer?"""
    print(f"{'page':>4} {'first':>6} {'etag':>5} {'last-modified':>14} {'conditional':>12} {'compressed':>11}")
    summary = {"etag": 0, "last_modified": 0, "not_modified": 0}
    for page in pages:
        status, headers = fetch_headers(page["url"], ["accept-encoding: gzip, br"])
        time.sleep(PAUSE_SECONDS)
        etag, modified = headers.get("etag"), headers.get("last-modified")
        conditional = "-"
        if status is not None and (etag or modified):
            validator = [f"if-none-match: {etag}"] if etag else [f"if-modified-since: {modified}"]
            second, _ = fetch_headers(page["url"], validator)
            conditional = "304" if second == 304 else str(second)
            time.sleep(PAUSE_SECONDS)
        summary["etag"] += bool(etag)
        summary["last_modified"] += bool(modified)
        summary["not_modified"] += conditional == "304"
        print(f"{page['id']:>4} {str(status):>6} {'yes' if etag else 'no':>5} {'yes' if modified else 'no':>14} "
              f"{conditional:>12} {headers.get('content-encoding', 'none'):>11}")
    print(f"\nOf {len(pages)} pages: {summary['etag']} send an ETag, {summary['last_modified']} send Last-Modified, "
          f"{summary['not_modified']} answered a conditional request with 304 (no body).")


def main():
    parser = argparse.ArgumentParser(description="Run the CPU probe stages.")
    parser.add_argument("--repeats", type=int, default=3, help=f"rounds to run (1 to {MAX_REPEATS})")
    parser.add_argument("--stages", default=",".join(DEFAULT_STAGES), help="comma-separated stages to run")
    parser.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT_SECONDS, help="seconds to wait for one probe request")
    parser.add_argument("--round2", action="store_true", help="run the stages fetch, fetch250, fetch_identity, and layout")
    parser.add_argument("--validators", action="store_true", help="check conditional-request support instead of probing")
    args = parser.parse_args()
    stages = ROUND2_STAGES if args.round2 else [stage for stage in args.stages.split(",") if stage]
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
        page_records = active_pages(base, cookie)
        if not page_records:
            print("No active pages to probe.")
            return 0
        if args.validators:
            check_validators(page_records)
            return 0
        pages = [page["id"] for page in page_records]
        started = datetime.now(timezone.utc)
        print(f"Probing {len(pages)} active pages, {args.repeats} round(s), stages: {', '.join(stages)}")
        failures = {}
        slow_pages = set()
        last_extract = {}
        last_layout = {}
        for _ in range(args.repeats):
            for stage in stages:
                for page_id in (pages[:1] if stage == "noop" else pages):
                    if page_id in slow_pages and stage in NETWORK_STAGES:
                        continue
                    status, body, _ = call(base, f"/api/owner/pages/{page_id}/probe/{stage}", "POST", {}, cookie,
                                           timeout=args.timeout, exit_on_error=False)
                    problem = None
                    if status is None:
                        problem = "no_response"
                    elif status != 200 or not isinstance(body, dict):
                        problem = describe(status, body)
                    elif body.get("ok") is False:
                        problem = body.get("reason", "failed")
                    elif body.get("extracted") is False:
                        problem = body.get("reason", "extraction failed")
                    if problem:
                        failures[(stage, problem)] = failures.get((stage, problem), 0) + 1
                        if stage in NETWORK_STAGES and problem in ("no_response", "timeout"):
                            slow_pages.add(page_id)
                    elif stage == "extract":
                        last_extract[page_id] = body
                    elif stage == "layout":
                        last_layout[page_id] = body
                    if stage in NETWORK_STAGES:
                        time.sleep(PAUSE_SECONDS)
        ended = datetime.now(timezone.utc)

        print(f"\nRun window (UTC): {started:%Y-%m-%d %H:%M:%S} to {ended:%Y-%m-%d %H:%M:%S}")
        if slow_pages:
            print(f"Skipped for the rest of the run after a timeout: page(s) {', '.join(str(p) for p in sorted(slow_pages))}")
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
        if last_layout:
            print("\nWhere the main element sits in the HTML (last round)")
            print(f"{'page':>4} {'html chars':>11} {'main starts':>12} {'main ends':>10}")
            for page_id in sorted(last_layout):
                item = last_layout[page_id]
                total, start, end = item.get("htmlChars", 0), item.get("mainStart", -1), item.get("mainEnd", -1)
                share = lambda value: "none" if value < 0 else f"{100 * value / max(total, 1):.0f}%"
                print(f"{page_id:>4} {total:>11} {share(start):>12} {share(end):>10}")
        print("\nNext: in the dashboard, export the Observability logs for the window above as CSV, then run")
        print("  python3 tools/summarize_logs.py path/to/export.csv")
        return 0
    finally:
        call(base, "/api/auth/logout", "POST", {}, cookie=cookie)


if __name__ == "__main__":
    sys.exit(main())
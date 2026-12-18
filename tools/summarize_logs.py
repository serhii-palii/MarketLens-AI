#!/usr/bin/env python3
# FILE: tools/summarize_logs.py
# Summarizes an exported Observability log file: CPU and wall time per checked page and per CPU probe stage, with no
# identifying fields.
# Run: python3 tools/summarize_logs.py path/to/export.csv
import csv
import re
import statistics
import sys
from collections import defaultdict

PROBE_ORDER = ["noop", "page", "reads", "content", "writes", "fetch", "fetch250", "fetch_identity", "layout", "extract", "extract2"]
CPU_LIMIT_MS = 10


def number(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def percentile(values, share):
    ordered = sorted(values)
    return ordered[int(share * (len(ordered) - 1))]


def median(values):
    return statistics.median(values) if values else None


def show(value):
    return "-" if value is None else f"{value:.1f}"


def print_probe_summary(by_stage, by_page_stage):
    print("\nCPU probe stages (CPU ms per request)")
    print(f"{'stage':<14} {'runs':>5} {'median':>7} {'p90':>6} {'max':>6}")
    for stage in PROBE_ORDER:
        values = by_stage.get(stage)
        if values:
            print(f"{stage:<14} {len(values):>5} {statistics.median(values):>7.1f} {percentile(values, 0.9):>6.1f} {max(values):>6.1f}")
    base = median(by_stage.get("noop", []))
    lookup = median(by_stage.get("page", []))
    print("\nEstimated cost of each part (median ms)")
    rows = [
        ("routing and sign-in check (noop)", base),
        ("one page lookup (page - noop)", None if base is None or lookup is None else lookup - base),
        ("reads of an unchanged check (reads - page)", None if lookup is None or not by_stage.get("reads") else median(by_stage["reads"]) - lookup),
        ("reading the stored text (content - page)", None if lookup is None or not by_stage.get("content") else median(by_stage["content"]) - lookup),
        ("one database write (writes - page) / 4", None if lookup is None or not by_stage.get("writes") else (median(by_stage["writes"]) - lookup) / 4),
        ("fetching a page (fetch - page)", None if lookup is None or not by_stage.get("fetch") else median(by_stage["fetch"]) - lookup),
        ("... with a 250 KB read cap (fetch250 - page)", None if lookup is None or not by_stage.get("fetch250") else median(by_stage["fetch250"]) - lookup),
        ("... asking for no compression (fetch_identity - page)", None if lookup is None or not by_stage.get("fetch_identity") else median(by_stage["fetch_identity"]) - lookup),
        ("extracting a page (extract - fetch)", None if not by_stage.get("extract") or not by_stage.get("fetch") else median(by_stage["extract"]) - median(by_stage["fetch"])),
        ("extracting a page (extract2 - extract)", None if not by_stage.get("extract2") or not by_stage.get("extract") else median(by_stage["extract2"]) - median(by_stage["extract"])),
    ]
    for label, value in rows:
        print(f"  {label:<54} {show(value):>7}")
    print("  Each download-based stage downloads by itself and CPU is logged in whole milliseconds, so differences of")
    print("  a millisecond or two between stages are within the noise.")

    variants = [stage for stage in ("fetch", "fetch250", "fetch_identity") if by_stage.get(stage)]
    pages = sorted({page for (page, stage) in by_page_stage if stage in variants})
    if len(variants) > 1 and pages:
        print("\nPer page (median CPU ms) for the fetch variants")
        print(f"{'page':>4} " + " ".join(f"{stage:>15}" for stage in variants))
        for page in pages:
            print(f"{page:>4} " + " ".join(f"{show(median(by_page_stage.get((page, stage), []))):>15}" for stage in variants))

    pages = sorted({page for (page, stage) in by_page_stage if stage in ("fetch", "extract", "extract2")})
    if pages and by_stage.get("extract2") and by_stage.get("extract"):
        print("\nPer page (median CPU ms): fetch, extract, extract2, and extraction alone (extract2 - extract)")
        print(f"{'page':>4} {'fetch':>7} {'extract':>8} {'extract2':>9} {'extraction':>11}")
        for page in pages:
            fetch_cpu = median(by_page_stage.get((page, "fetch"), []))
            extract_cpu = median(by_page_stage.get((page, "extract"), []))
            extract2_cpu = median(by_page_stage.get((page, "extract2"), []))
            alone = None if extract_cpu is None or extract2_cpu is None else extract2_cpu - extract_cpu
            flag = "  over the limit" if alone is not None and alone > CPU_LIMIT_MS else ""
            print(f"{page:>4} {show(fetch_cpu):>7} {show(extract_cpu):>8} {show(extract2_cpu):>9} {show(alone):>11}{flag}")


def main(path):
    with open(path, newline="", encoding="utf-8") as handle:
        rows = list(csv.DictReader(handle))
    by_page = defaultdict(list)
    by_stage = defaultdict(list)
    by_page_stage = defaultdict(list)
    other = defaultdict(list)
    outcomes = defaultdict(int)
    for row in rows:
        cpu = number(row.get("$workers.cpuTimeMs"))
        wall = number(row.get("$workers.wallTimeMs"))
        if cpu is None:
            continue
        message = row.get("source.message", "")
        probe = re.search(r"/pages/(\d+)/probe/(\w+)", message)
        match = re.search(r"/pages/(\d+)/check", message)
        outcomes[row.get("$workers.outcome", "unknown")] += 1
        if probe:
            by_stage[probe.group(2)].append(cpu)
            by_page_stage[(int(probe.group(1)), probe.group(2))].append(cpu)
        elif match:
            by_page[int(match.group(1))].append((cpu, wall))
        else:
            route = re.sub(r"\d+", "N", re.sub(r"https?://[^/\s]+", "", message))[:40] or "(no route)"
            other[route].append(cpu)

    print(f"rows: {len(rows)}   outcomes: {dict(outcomes)}")
    problems = [row for row in rows if row.get("$workers.outcome") not in (None, "", "ok")]
    if problems:
        print("\nRequests that did not finish normally (route pattern, outcome, status, cpu ms, wall ms)")
        for row in problems[:10]:
            route = re.sub(r"\d+", "N", re.sub(r"https?://[^/\s]+", "", row.get("source.message", "")))[:40]
            print(f"  {route:<40} {row.get('$workers.outcome')} {row.get('$workers.event.response.status', '')} "
                  f"{row.get('$workers.cpuTimeMs', '')} {row.get('$workers.wallTimeMs', '')}")
    if by_page:
        print("\nPage checks (CPU and wall time in ms)")
        print(f"{'page':>4} {'runs':>4} {'cpu median':>10} {'cpu max':>8} {'wall median':>11}")
        for page_id in sorted(by_page):
            samples = by_page[page_id]
            cpus = [c for c, _ in samples]
            walls = [w for _, w in samples if w is not None]
            print(f"{page_id:>4} {len(samples):>4} {statistics.median(cpus):>10.0f} {max(cpus):>8.0f} "
                  f"{(statistics.median(walls) if walls else 0):>11.0f}")
        everything = [c for samples in by_page.values() for c, _ in samples]
        print(f"all checks: runs {len(everything)}, cpu median {statistics.median(everything):.0f}, "
              f"p90 {percentile(everything, 0.9):.0f}, max {max(everything):.0f}")
    if by_stage:
        print_probe_summary(by_stage, by_page_stage)

    if other:
        print("\nOther requests (route pattern, runs, cpu median, p90, max, and how many ran over the 10 ms limit)")
        print(f"{'':<40} {'runs':>4} {'median':>6} {'p90':>6} {'max':>6} {'over':>5}")
        for route, values in sorted(other.items(), key=lambda item: -len(item[1]))[:8]:
            over = sum(1 for value in values if value > CPU_LIMIT_MS)
            print(f"{route:<40} {len(values):>4} {statistics.median(values):>6.0f} {percentile(values, 0.9):>6.0f} "
                  f"{max(values):>6.0f} {over:>5}")
    print("\nThis output has no addresses or timestamps; page numbers are local row numbers. It is safe to share.")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: python3 tools/summarize_logs.py path/to/export.csv")
    main(sys.argv[1])
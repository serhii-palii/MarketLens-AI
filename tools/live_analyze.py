#!/usr/bin/env python3
# FILE: tools/live_analyze.py
# Runs the AI analysis on confirmed changes that are waiting for it and prints a short summary that is safe to share.
# Run: python3 tools/live_analyze.py [--list] [--force CHANGE_ID ...]
#   --list   show the changes that are waiting, without using any AI budget
#   --force  analyze the given change ids even if they were judged minor or were analyzed before
# The summary contains public page text and counts only: no address, key, or cookie.
import argparse

from live_check import all_pages
from ml_api import session


def clip(text, width):
    text = " ".join(str(text).split())
    return text if len(text) <= width else text[: width - 1] + "…"


def waiting_changes(api):
    rows = []
    for page_id, site, label in all_pages(api):
        status, body = api.call("GET", f"/api/owner/pages/{page_id}/changes")
        for change in body.get("changes", []) if status == 200 else []:
            rows.append((change, f"{site} / {label}"))
    return sorted(rows, key=lambda row: row[0]["id"])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--list", action="store_true", help="only list the changes, do not analyze")
    parser.add_argument("--force", nargs="*", type=int, default=[], help="change ids to analyze regardless of state")
    args = parser.parse_args()

    with session() as api:
        changes = waiting_changes(api)
        print(f"\n{'change':>6}  {'page':<34} {'score':>5} {'state':<10} {'types'}")
        for change, label in changes:
            print(f"{change['id']:>6}  {clip(label, 34):<34} {change['score']:>5} {change['analysisState']:<10} {','.join(change['types'])}")
        if args.list:
            return

        targets = [(c, label, False) for c, label in changes if c["analysisState"] in ("pending", "failed")]
        known = {c["id"] for c, _ in changes}
        targets += [(c, label, True) for c, label in changes if c["id"] in args.force]
        targets += [({"id": missing}, "(unknown change)", True) for missing in args.force if missing not in known]
        if not targets:
            print("\nNothing is waiting for analysis.")
            return

        total = 0.0
        print(f"\nAnalyzing {len(targets)} change(s)...")
        for change, label, force in targets:
            status, body = api.call("POST", f"/api/owner/changes/{change['id']}/analyze", {"force": True} if force else {})
            result = body.get("result", {}) if status == 200 else {}
            outcome = result.get("status", f"http_{status}")
            total += result.get("neurons", 0) or 0
            print(f"\nchange {change['id']} ({clip(label, 40)}): {outcome}"
                  + (f" ({body.get('error')})" if status != 200 else ""))
            if outcome == "completed":
                print(f"  {result['category']} / {result['priority']} / confidence {result['confidence']}: {clip(result['title'], 90)}")
                print(f"  {result['modelCalls']} model call(s), {result['toolCalls']} tool call(s), about {result['neurons']} neurons")
                status, detail = api.call("GET", f"/api/owner/analyses/{result['analysisId']}")
                finding = (detail.get("analysis", {}).get("output") or {}).get("finding", {}) if status == 200 else {}
                for key in ("observed_change", "interpretation", "uncertainty"):
                    if finding.get(key):
                        print(f"  {key}: {clip(finding[key], 200)}")
                for item in finding.get("evidence", [])[:3]:
                    print(f"  evidence ({item['source']}): {clip(item['quote'], 150)}")
            elif outcome == "failed":
                print(f"  reason: {clip(result.get('reason', ''), 200)}")
        print(f"\nApproximate neurons used in this run: {total:.0f} of the 10,000 daily allowance.")
    print("\nThe summary above contains public page text only and is safe to share.")


if __name__ == "__main__":
    main()
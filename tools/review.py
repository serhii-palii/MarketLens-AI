#!/usr/bin/env python3
# FILE: tools/review.py
# Terminal review of findings: walks through the review queue and records decisions through the owner API.
# Run: python3 tools/review.py                 walk through pending findings, one at a time
#      python3 tools/review.py --list          print the queue without changing anything
#      python3 tools/review.py --state needs_review     pick the state to walk through or list (default: pending)
#      python3 tools/review.py --history 12    show every review action of analysis 12
#      python3 tools/review.py --shape 12      print only the key names and value types of analysis 12 (no texts)
#      add --include-minor to include findings the model judged not significant
#   The address and the owner key are asked at runtime (the key is typed hidden and never stored). Requests go through
#   curl, so the system's certificates are used.
#   Unlike review_check.py, this tool shows competitor names and finding texts on your screen. Do not paste its output
#   into a chat or an issue.
import argparse
import getpass
import re
import sys
import textwrap

from review_check import call, describe

SESSION_COOKIE = "ml_session"
STATES = ("pending", "approved", "rejected", "needs_review")
CHOICES = {"a": "approved", "r": "rejected", "n": "needs_review", "p": "pending"}
MIN_REJECTION_NOTE = 5  # keep in step with MIN_REJECTION_NOTE_LENGTH in api/src/schemas.ts
# Page texts and model output are untrusted: control characters (including terminal escape sequences) are removed.
CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]")


def clean(value):
    return " ".join(CONTROL.sub("", str(value)).split())


def wrap(text, indent="  ", width=100):
    return textwrap.fill(clean(text), width=width, initial_indent=indent, subsequent_indent=indent)


def sign_in(base, key):
    status, body, cookies = call(base, "/api/auth/login", "POST", {"accessKey": key})
    cookie = next((c.split(";", 1)[0] for c in cookies if c.startswith(SESSION_COOKIE + "=")), None)
    if status != 200 or cookie is None:
        print(f"Sign-in failed: {describe(status, body)}")
        return None
    return cookie


def fetch_queue(base, cookie, state, include_minor, max_pages=5):
    items, cursor = [], None
    for _ in range(max_pages):
        path = f"/api/owner/analyses?state={state}&limit=100"
        path += "&includeMinor=true" if include_minor else ""
        path += f"&before={cursor}" if cursor else ""
        status, body, _ = call(base, path, cookie=cookie)
        if status != 200 or not isinstance(body, dict):
            print(f"Could not load the queue: {describe(status, body)}")
            sys.exit(1)
        items += body.get("analyses", [])
        cursor = body.get("nextCursor")
        if cursor is None:
            break
    return items


def one_line(item):
    return (
        f"#{item['analysisId']:<5} {item['reviewState']:<12} {clean(item.get('priority') or '-'):<7} "
        f"{clean(item.get('category') or '-'):<12} {clean(item['competitorName'])} | {clean(item.get('title') or '(no title)')}"
    )


def print_history(base, cookie, analysis_id):
    status, body, _ = call(base, f"/api/owner/analyses/{analysis_id}/reviews", cookie=cookie)
    if status != 200 or not isinstance(body, dict):
        print(f"Could not load the history: {describe(status, body)}")
        return
    print(f"  Current state: {body.get('reviewState')}")
    for action in body.get("reviews", []):
        print(f"  {action['createdAt']}  {action['state']}" + (f": {clean(action['note'])}" if action.get("note") else ""))
    if not body.get("reviews"):
        print("  (no review actions yet)")


def find_finding(value, depth=0):
    """Returns the dict that holds the finding fields, wherever the stored output keeps it."""
    if depth > 4:
        return None
    if isinstance(value, dict):
        if "observed_change" in value or "observedChange" in value:
            return value
        children = value.values()
    elif isinstance(value, list):
        children = value
    else:
        return None
    for child in children:
        found = find_finding(child, depth + 1)
        if found is not None:
            return found
    return None


def pick(source, *names):
    for name in names:
        if source.get(name):
            return source[name]
    return None


def print_generic(value, indent="  ", depth=0):
    """Prints any JSON value as plain indented text, for outputs that do not have the expected fields."""
    if depth > 5:
        return
    if isinstance(value, dict):
        for key, child in value.items():
            if isinstance(child, (dict, list)):
                print(f"{indent}{clean(key)}:")
                print_generic(child, indent + "  ", depth + 1)
            else:
                print(wrap(f"{clean(key)}: {clean(child)[:600]}", indent))
    elif isinstance(value, list):
        for child in value[:8]:
            if isinstance(child, (dict, list)):
                print(f"{indent}-")
                print_generic(child, indent + "  ", depth + 1)
            else:
                print(wrap(f"- {clean(child)[:600]}", indent))


def shape(value, depth=0):
    """Describes the structure of a JSON value without any of its text."""
    if depth > 6:
        return "..."
    if isinstance(value, dict):
        return "{" + ", ".join(f"{clean(key)}: {shape(child, depth + 1)}" for key, child in value.items()) + "}"
    if isinstance(value, list):
        return f"list[{len(value)}]" + (f" of {shape(value[0], depth + 1)}" if value else "")
    if isinstance(value, str):
        return f"str({len(value)})"
    return type(value).__name__


def print_provenance(output):
    """Shows where the finding came from, and warns when the page text looked like an attempt to instruct the model."""
    provenance = output.get("provenance") if isinstance(output, dict) else None
    if not isinstance(provenance, dict):
        return
    deterministic = provenance.get("deterministic")
    deterministic = deterministic if isinstance(deterministic, dict) else {}
    types = ", ".join(clean(kind) for kind in deterministic.get("types") or []) or "-"
    print(wrap(
        f"Provenance: detected {clean(provenance.get('detectedAt', '?'))}; analyzed {clean(provenance.get('analyzedAt', '?'))}; "
        f"change types {types}; score {clean(deterministic.get('score', '?'))}; model {clean(provenance.get('model', '?'))}"
    ))
    flags = provenance.get("flags")
    if isinstance(flags, dict) and flags.get("injectionSuspected"):
        print(wrap("WARNING: instruction-like text was found in the page (prompt injection suspected). "
                   "Check this finding against the live page before approving."))


def print_item(base, cookie, item, position, total):
    print("\n" + "=" * 100)
    print(f"[{position}/{total}] #{item['analysisId']}  {item['reviewState']}  priority {clean(item.get('priority') or '-')}"
          f"  category {clean(item.get('category') or '-')}  confidence {item.get('confidence')}")
    print(wrap(f"{item['competitorName']} - {item['pageLabel']} ({item['pageUrl']})", ""))
    if item.get("superseded"):
        print("  Note: this change was analyzed again later; a newer analysis exists.")
    if item.get("reviewNote"):
        print(wrap(f"Last note: {item['reviewNote']}"))

    status, body, _ = call(base, f"/api/owner/analyses/{item['analysisId']}", cookie=cookie)
    analysis = body.get("analysis") if status == 200 and isinstance(body, dict) else None
    output = analysis.get("output") if isinstance(analysis, dict) else None
    finding = find_finding(output)
    if finding is not None:
        print("\n" + wrap(finding.get("title") or item.get("title") or ""))
        for label, names in (("What changed", ("observed_change", "observedChange")), ("Interpretation", ("interpretation",)),
                             ("Potential impact", ("potential_impact", "potentialImpact")), ("Uncertainty", ("uncertainty",))):
            text = pick(finding, *names)
            if text:
                print(wrap(f"{label}: {text}"))
        for evidence in finding.get("evidence") or []:
            if isinstance(evidence, dict):
                print(wrap(f"[{clean(evidence.get('source', '?'))}] \"{evidence.get('quote', '')}\"", "    "))
    elif output is not None:
        print("\n" + wrap(item.get("title") or ""))
        print("  (the stored output has an unexpected shape; showing it as stored)")
        print_generic(output)
    else:
        print(wrap(f"(details unavailable: {describe(status, body)})"))
        print(wrap(item.get("title") or ""))
    print_provenance(output)


def record(base, cookie, analysis_id, state, note):
    status, body, _ = call(base, f"/api/owner/analyses/{analysis_id}/review", "POST", {"state": state, "note": note}, cookie)
    if status == 201:
        print(f"  Recorded: {state}")
        return True
    if status == 409 and isinstance(body, dict) and body.get("error") == "no_change":
        print(f"  Already {body.get('state')}. Add a note to record an annotation.")
    else:
        print(f"  Not recorded: {describe(status, body)}")
    return False


def ask_note(state):
    if state == "rejected":
        while True:
            note = input(f"  Reason for rejecting (at least {MIN_REJECTION_NOTE} characters, Enter to cancel): ").strip()
            if not note or len(note) >= MIN_REJECTION_NOTE:
                return note or None
            print("  Too short.")
    return input("  Note (optional, Enter to skip): ").strip()


def walk(base, cookie, items):
    done = {}
    for position, item in enumerate(items, 1):
        print_item(base, cookie, item, position, len(items))
        while True:
            try:
                answer = input("\n[a]pprove  [r]eject  [n]eeds review  [p]ending (reopen)  [s]kip  [h]istory  [q]uit > ").strip().lower()
            except (EOFError, KeyboardInterrupt):
                answer = "q"
            if answer in CHOICES:
                note = ask_note(CHOICES[answer])
                if note is None:
                    continue
                if record(base, cookie, item["analysisId"], CHOICES[answer], note):
                    done[CHOICES[answer]] = done.get(CHOICES[answer], 0) + 1
                    break
            elif answer == "s":
                break
            elif answer == "h":
                print_history(base, cookie, item["analysisId"])
            elif answer == "q":
                return done
            else:
                print("  Choose a, r, n, p, s, h, or q.")
    return done


def main():
    parser = argparse.ArgumentParser(description="Review findings from the terminal.")
    parser.add_argument("--list", action="store_true", help="print the queue and exit")
    parser.add_argument("--state", choices=STATES, default="pending", help="state to list or walk through")
    parser.add_argument("--history", type=int, metavar="ID", help="show the review history of one analysis")
    parser.add_argument("--shape", type=int, metavar="ID", help="print the structure (key names and types only) of one analysis")
    parser.add_argument("--include-minor", action="store_true", help="include findings judged not significant")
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
        if args.shape is not None:
            status, body, _ = call(base, f"/api/owner/analyses/{args.shape}", cookie=cookie)
            analysis = body.get("analysis") if status == 200 and isinstance(body, dict) else None
            print(shape(analysis) if analysis is not None else f"Could not load the analysis: {describe(status, body)}")
            return 0
        if args.history is not None:
            print_history(base, cookie, args.history)
            return 0
        items = fetch_queue(base, cookie, args.state, args.include_minor)
        if not items:
            print(f"Nothing to review in state '{args.state}'.")
            return 0
        if args.list:
            print(f"{len(items)} finding(s) in state '{args.state}':")
            for item in items:
                print(one_line(item))
            return 0
        done = walk(base, cookie, items)
        print("\nSession summary: " + (", ".join(f"{count} {state}" for state, count in done.items()) or "no decisions recorded"))
        return 0
    finally:
        call(base, "/api/auth/logout", "POST", {}, cookie=cookie)


if __name__ == "__main__":
    sys.exit(main())
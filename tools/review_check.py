#!/usr/bin/env python3
# FILE: tools/review_check.py
# Smoke check for the review API: signs in, then prints the review counts and how the first page of the queue is split.
# Run: python3 tools/review_check.py
#   The address (default http://localhost:8787) and the owner key are asked at runtime. The key is typed hidden and
#   never stored. Requests go through curl (like the other tools), so the system's certificates are used.
#   Only status codes, error codes, and counts are printed: no names, titles, or addresses.
import getpass
import json
import subprocess
import sys
from collections import Counter

SESSION_COOKIE = "ml_session"


def quote(value):
    """Quotes a value for a curl config file."""
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def call(base, path, method="GET", body=None, cookie=None, timeout=20, exit_on_error=True):
    """Returns (status, parsed JSON or None, list of Set-Cookie values). Never raises on HTTP errors.

    When curl itself fails (no connection, timeout), the program stops with a message, or, with exit_on_error=False,
    the call returns (None, None, []).

    The request is given to curl on standard input, so the key and the session cookie never appear in the process list.
    """
    config = [f"url = {quote(base + path)}", f"request = {quote(method)}"]
    if body is not None:
        config.append('header = "content-type: application/json"')
        config.append(f"data = {quote(json.dumps(body))}")
    if cookie:
        config.append(f"header = {quote('cookie: ' + cookie)}")
    result = subprocess.run(
        ["curl", "-s", "-i", "--max-time", str(timeout), "-K", "-"],
        input="\n".join(config) + "\n",
        capture_output=True,
        text=True,
    )
    if result.returncode != 0 or not result.stdout:
        if not exit_on_error:
            return None, None, []
        reason = {6: "the address could not be resolved", 7: "connection refused", 28: "timed out", 35: "TLS handshake failed", 60: "the certificate was not trusted"}.get(
            result.returncode, f"curl exit code {result.returncode}"
        )
        print(f"Could not reach the server: {reason}")
        sys.exit(1)

    text = result.stdout.replace("\r\n", "\n")
    while True:  # skip interim responses such as "100 Continue"
        head, _, rest = text.partition("\n\n")
        if head.startswith("HTTP/") and head.split(" ", 2)[1].startswith("1"):
            text = rest
            continue
        break
    lines = head.split("\n")
    status = int(lines[0].split(" ", 2)[1])
    cookies = [line.split(":", 1)[1].strip() for line in lines[1:] if line.lower().startswith("set-cookie:")]
    try:
        parsed = json.loads(rest) if rest.strip() else None
    except ValueError:
        parsed = None
    return status, parsed, cookies


def describe(status, body):
    code = body.get("error") if isinstance(body, dict) else None
    return f"{status}" + (f" ({code})" if code else "")


def main():
    base = input("Address of the app [http://localhost:8787]: ").strip() or "http://localhost:8787"
    if not base.startswith(("http://", "https://")):
        print("The address must start with http:// or https://")
        return 1
    base = base.rstrip("/")
    key = getpass.getpass("Owner key (hidden): ")

    status, body, _ = call(base, "/api/health")
    print(f"health: {describe(status, body)}")

    status, body, set_cookies = call(base, "/api/auth/login", "POST", {"accessKey": key})
    print(f"login: {describe(status, body)}")
    cookie = None
    for header in set_cookies:
        if header.startswith(SESSION_COOKIE + "="):
            cookie = header.split(";", 1)[0]
    if status != 200 or not cookie:
        print("Stopped: no session. 404 means the address does not reach the Worker's API;")
        print("401 means the key is wrong; 429 means too many failed attempts today; 503 means the secrets are not set.")
        return 1

    status, body, _ = call(base, "/api/owner/review/summary", cookie=cookie)
    print(f"summary: {describe(status, body)}")
    if status == 200 and isinstance(body, dict):
        print("  counts:", body.get("counts"))

    status, body, _ = call(base, "/api/owner/analyses?limit=100", cookie=cookie)
    print(f"queue: {describe(status, body)}")
    if status == 200 and isinstance(body, dict):
        items = body.get("analyses", [])
        states = Counter(item.get("reviewState") for item in items)
        print(f"  items on first page: {len(items)}; by state: {dict(states)}; more pages: {body.get('nextCursor') is not None}")

    call(base, "/api/auth/logout", "POST", {}, cookie=cookie)
    return 0


if __name__ == "__main__":
    sys.exit(main())
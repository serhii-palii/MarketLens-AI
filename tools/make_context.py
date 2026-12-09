#!/usr/bin/env python3
# FILE: tools/make_context.py
# Builds one context file for a new chat: a file tree plus selected source files, with private values redacted.
# Run: python3 tools/make_context.py [--out context-bundle.md] [--full] [--with-tests] [--with-instructions]
#   --full               include every selected file in full (default: stable modules are shortened to an outline)
#   --with-tests         include all test files (default: only one example test and the test helper)
#   --with-instructions  include PROJECT_INSTRUCTIONS.md (default: leave it out, it belongs in the project instructions)
# Only files on the allowlist below are read. Secrets files are never touched.

import argparse
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SKIP_DIRS = {"node_modules", ".wrangler", "dist", ".git", "__pycache__", ".vscode", "coverage"}
SKIP_FILES = {"package-lock.json", "worker-configuration.d.ts", ".DS_Store", "context-bundle.md"}
NEVER_READ = (".dev.vars", ".env")

ALWAYS_FULL = ["README.md", "package.json", "api/package.json", "api/tsconfig.json", "api/wrangler.jsonc", "api/.dev.vars.example",
               "web/package.json", "web/tsconfig.json", "web/vite.config.ts", "web/index.html"]
GLOBS = ["api/migrations/*.sql", "api/src/*.ts", "web/src/**/*"]
EXAMPLE_TESTS = {"api/src/owner-routes.test.ts", "api/src/test-database.ts"}
OUTLINE_ONLY = {"api/src/url-safety.ts", "api/src/robots.ts", "api/src/page-extraction.ts", "api/src/collection.ts",
                "api/src/analysis-agent.ts"}
LANGUAGES = {".ts": "ts", ".tsx": "tsx", ".sql": "sql", ".json": "json", ".jsonc": "jsonc", ".css": "css", ".html": "html",
             ".md": "markdown", ".py": "python", ".example": "bash"}

REDACTIONS = [
    (re.compile(r'("database_id"\s*:\s*)"[^"]*"'), r'\1"<REDACTED>"', "database ids"),
    (re.compile(r"\b[0-9a-fA-F]{48,}\b"), "<REDACTED_HEX>", "long hex values"),
    (re.compile(r"^(\s*(?:OWNER_ACCESS_KEY|SESSION_SECRET)\s*=).*$", re.M), r"\1<REDACTED>", "secret assignments"),
    (re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+"), "<REDACTED_EMAIL>", "email addresses"),
    (re.compile(r"[\w-]+\.[\w-]+\.workers\.dev"), "<name>.<subdomain>.workers.dev", "workers.dev addresses"),
]


def redact(text, counts):
    for pattern, replacement, label in REDACTIONS:
        text, found = pattern.subn(replacement, text)
        if found:
            counts[label] = counts.get(label, 0) + found
    return text


def rel(path):
    return path.relative_to(ROOT).as_posix()


def all_files():
    for path in sorted(ROOT.rglob("*")):
        if path.is_file() and not (set(path.relative_to(ROOT).parts) & SKIP_DIRS) and path.name not in SKIP_FILES:
            yield path


def outline(text):
    """Header comment plus the first line of every exported declaration."""
    lines = text.splitlines()
    kept = lines[:2] + ["// (outline only: the full file is in the repository)"]
    kept += [line for line in lines[2:] if re.match(r"^export (async )?(function|const|class|interface|type|enum) ", line)]
    return "\n".join(kept)


def selected(args):
    chosen = {}
    for name in ALWAYS_FULL:
        chosen[name] = "full"
    for pattern in GLOBS:
        for path in sorted(ROOT.glob(pattern)):
            if path.is_file() and path.name not in SKIP_FILES:
                chosen[rel(path)] = "full"
    for name in list(chosen):
        if name.endswith(".test.ts") and not args.with_tests and name not in EXAMPLE_TESTS:
            del chosen[name]
        elif name in OUTLINE_ONLY and not args.full:
            chosen[name] = "outline"
    for path in sorted((ROOT / "tools").glob("*.py")):
        chosen[rel(path)] = "header"
    if args.with_instructions:
        chosen["PROJECT_INSTRUCTIONS.md"] = "full"
    return {name: mode for name, mode in chosen.items() if (ROOT / name).is_file() and not Path(name).name.startswith(NEVER_READ)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default="context-bundle.md")
    parser.add_argument("--full", action="store_true")
    parser.add_argument("--with-tests", action="store_true")
    parser.add_argument("--with-instructions", action="store_true")
    args = parser.parse_args()

    chosen = selected(args)
    counts = {}
    sections, sizes = [], []
    for name, mode in chosen.items():
        text = (ROOT / name).read_text(encoding="utf-8", errors="replace")
        if mode == "outline":
            text = outline(text)
        elif mode == "header":
            text = "\n".join(text.splitlines()[:6])
        text = redact(text, counts).rstrip("\n")
        language = LANGUAGES.get(Path(name).suffix, "")
        sections.append(f"### {name}" + (" (outline)" if mode == "outline" else " (header only)" if mode == "header" else "")
                        + f"\n```{language}\n{text}\n```\n")
        sizes.append((len(text), name))

    tree = []
    for path in all_files():
        name = rel(path)
        if Path(name).name.startswith(NEVER_READ):
            continue
        try:
            lines = sum(1 for _ in path.open(encoding="utf-8", errors="replace"))
        except OSError:
            lines = 0
        tree.append(f"{'*' if name in chosen else ' '} {name} ({lines} lines)")

    header = ("# MarketLens AI: context bundle\n\nGenerated for a new chat. Private values are redacted. "
              "In the tree, * marks files included below; other files exist in the repository.\n\n## File tree\n```\n"
              + "\n".join(tree) + "\n```\n\n## Files\n\n")
    output = ROOT / args.out
    output.write_text(header + "\n".join(sections), encoding="utf-8")

    total = sum(size for size, _ in sizes)
    print(f"Wrote {output.name}: {len(chosen)} files, about {total // 4:,} tokens.")
    print("Largest included files:", ", ".join(f"{name} ({size // 4:,} tokens)" for size, name in sorted(sizes, reverse=True)[:5]))
    print("Redactions:", ", ".join(f"{count} {label}" for label, count in counts.items()) or "none needed")
    if total // 4 > 90_000:
        print("This is large. Run without --full or --with-tests to shorten it.")
    print("Skim the file once before uploading it. It contains source code only: no keys, cookies, ids, or addresses.")


if __name__ == "__main__":
    main()
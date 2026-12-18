<!-- FILE: README.md -->
<!-- Product overview, current state, and setup instructions for MarketLens AI. -->

# MarketLens AI

MarketLens AI monitors publicly available competitor and market information, detects meaningful changes, and turns them into evidence-backed business insights that a person reviews before they are trusted.

> **Status:** early development. Collection, change detection, AI analysis, and human review work through the owner API and terminal tools; the dashboard, scheduled monitoring, and public demo are not built yet. Only the items listed under "Current features" exist today.

## Current features

- API Worker with a health endpoint that checks both database connections.
- Single-origin design: one Worker serves both the frontend and the API, and grants no cross-origin access.
- Frontend shell (React) that calls the API and displays connection status.
- Database schema (four migrations) with automated tests for constraints, cascades, immutable analyses and review history, and review rules.
- Owner login with a signed session cookie, and an owner-only API for managing competitors and monitored pages, with input validation.
- Safe page collection (URL and DNS checks, robots.txt, size and redirect limits), content extraction, and snapshot storage, runnable on demand through the owner API.
- Change detection: a new page version is confirmed by a second sighting, pages that flip between variants are recognized, and confirmed changes get a deterministic diff and a significance score.
- A bounded AI analysis workflow (Cloudflare Workers AI) that produces validated findings whose evidence quotes must appear verbatim in the stored page text.
- Human review of findings (approve, reject, needs review, with notes) kept as an append-only history. A new AI analysis never changes an earlier decision, the database enforces the review rules, and deleting a page or competitor that has reviewed findings needs an explicit override.
- Dependency-free Python tools in `tools/` for live checks and for reviewing findings in the terminal.

## Limitations

- Collection and analysis run on demand; scheduled monitoring is not built yet.
- There is no dashboard yet: review happens through the owner API and a terminal tool.
- The public demo and its bot protection are not built yet.
- CPU time per page check on the free plan is still being measured; it must be settled before scheduling is added.
- Priority ratings from the model are not calibrated yet.
- Sites that vary content by visitor location, and pages that render in the browser, can produce noisy or empty results. Very large pages are truncated.

## Scope and plans

- **Marketing intelligence:** positioning, messaging, pricing, offers, content, and campaign signals.
- **Product intelligence:** features, releases, integrations, plans, and packaging.
- Deterministic change detection before any AI interpretation.
- A bounded AI workflow that produces structured, evidence-linked findings.
- Human review (approve, reject, annotate) with decisions that AI runs never overwrite.
- A public demo with sample data and a private owner workspace, kept in separate databases.
- Operation within free-tier limits, with graceful handling of exhausted quotas.

Change detection, the AI workflow, and human review exist in a first form (see "Current features"). The public demo and scheduled monitoring are planned.

Only collection of ordinary, publicly accessible HTML pages is planned. Pages that need browser rendering, logins, or bot-protection bypass are out of scope.

## Technology overview

| Area           | Technology                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------ |
| Frontend       | React, TypeScript, Vite, Tailwind CSS, Lucide icons                                              |
| Backend        | Cloudflare Worker with Hono, exposing a REST API and serving the built frontend as static assets |
| Database       | Cloudflare D1 (SQLite-compatible): one database for the private workspace and one for the demo   |
| AI             | Cloudflare Workers AI, with the model chosen through server configuration                        |
| Scheduling     | Cron Triggers (planned)                                                                          |
| Tests          | Vitest, with Playwright added when screens warrant browser tests                                 |
| Source control | Git and GitHub                                                                                   |

Exact dependency versions are declared in the `package.json` files.

## Architecture overview

```
Public sources → Collection → Extraction and normalization → Change detection and deduplication
      → Database → AI analysis → Evidence validation → Human review → Dashboard
```

The collection and change-detection stages run without AI, so snapshots and detected changes stay available when AI is unavailable. The frontend and the API ship as one Worker deployment: requests to `/api/*` run the API code, and every other path is served from the built frontend. During development the frontend dev server forwards `/api` calls to the local Worker.

```
api/     Worker (API routes, collection, analysis, review, scheduling) and deployment configuration
web/     Frontend application (built into web/dist and served by the Worker)
tools/   Dependency-free Python helpers for manual checks and terminal review
```

## Local setup

Requirements: Node.js 22.22 or newer (or 24.15 or newer) and npm.

```bash
npm install
```

`npm install` also generates the API's binding types (`api/worker-configuration.d.ts`, which is not tracked in Git).

Local secrets (an owner access key and a session secret) live in the Git-ignored file `api/.dev.vars`. They are never committed.

## Development commands

| Command                            | Purpose                                                                                                  |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `npm run dev:api`                  | Start the Worker locally at http://localhost:8787 (API, plus the frontend from the last `npm run build`) |
| `npm run dev:web`                  | Start the frontend dev server at http://localhost:5173, forwarding `/api` to the Worker                  |
| `npm test`                         | Run the API tests                                                                                        |
| `npm run typecheck`                | Type-check both workspaces                                                                               |
| `npm run build`                    | Build the frontend                                                                                       |
| `npm run types -w api`             | Regenerate API binding types after changing `api/wrangler.jsonc`                                         |
| `npm run db:migrate:local -w api`  | Apply the database migrations to the local databases                                                     |
| `npm run db:migrate:remote -w api` | Apply the database migrations to the deployed databases                                                  |
| `npm run deploy`                   | Build the frontend and deploy the Worker                                                                 |

## Tools

The Python helpers in `tools/` need only Python 3 and `curl`. They ask for the app address and the owner key when they run (the key is typed hidden and never stored).

```bash
python3 tools/review_check.py   # smoke check of the review API; prints only status codes and counts
python3 tools/review.py         # review findings in the terminal (shows competitor names and finding texts on screen)
```

Other helpers cover live page checks, analysis runs, snapshot inspection, log summaries, and building a redacted source bundle for sharing with an AI assistant.

## Deployment

The application runs as one Cloudflare Worker with two D1 databases. Apply the migrations first, then deploy:

```bash
npm run db:migrate:remote -w api
npm run deploy
```

The owner access key and the session secret are set as Worker secrets and are never committed.

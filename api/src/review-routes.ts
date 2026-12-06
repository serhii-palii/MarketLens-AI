// FILE: api/src/review-routes.ts
// Owner-only routes for human review: the review queue, review actions with history, and counts per state.
import { Hono, type Context, type MiddlewareHandler } from "hono";
import type { ZodError } from "zod";
import type { AppEnv } from "./owner-auth";
import {
  countReviewStates,
  listReviewHistory,
  listReviewQueue,
  recordReview,
} from "./review-store";
import {
  reviewQuerySchema,
  reviewRequestSchema,
  reviewSummaryQuerySchema,
} from "./schemas";

type OwnerContext = Context<AppEnv>;

// Identifiers in paths are plain positive integers.
function parseId(value: string | undefined): number | null {
  if (value === undefined || !/^\d{1,12}$/.test(value)) return null;
  const id = Number(value);
  return id > 0 ? id : null;
}

function invalidRequest(c: OwnerContext, error: ZodError) {
  const issues = error.issues.map((issue) => ({
    path: issue.path.join("."),
    message: issue.message,
  }));
  return c.json({ error: "invalid_request", issues }, 400);
}

// Browsers attach an Origin header to cross-site writes. A request that names a different origin is refused, on top of
// the strict session cookie. Requests without an Origin header (scripts and tools) are unaffected.
const sameOriginWrites: MiddlewareHandler<AppEnv> = async (c, next) => {
  const origin = c.req.header("origin");
  if (
    c.req.method === "POST" &&
    origin !== undefined &&
    origin !== new URL(c.req.url).origin
  ) {
    return c.json({ error: "cross_origin_request" }, 403);
  }
  await next();
};

export const reviewRoutes = new Hono<AppEnv>();

reviewRoutes.use("*", sameOriginWrites);

// Review queue: succeeded analyses with their current review state, newest first. Texts come from external pages and
// from the model, so clients must display them as plain text.
reviewRoutes.get("/analyses", async (c) => {
  const query = reviewQuerySchema.safeParse(c.req.query());
  if (!query.success) return invalidRequest(c, query.error);
  const page = await listReviewQueue(c.env.DB_PRIVATE, query.data);
  return c.json({ analyses: page.items, nextCursor: page.nextCursor });
});

reviewRoutes.get("/review/summary", async (c) => {
  const query = reviewSummaryQuerySchema.safeParse(c.req.query());
  if (!query.success) return invalidRequest(c, query.error);
  return c.json({
    counts: await countReviewStates(c.env.DB_PRIVATE, query.data),
  });
});

// Appends a review action. Earlier actions and the analysis itself are never changed.
reviewRoutes.post("/analyses/:id/review", async (c) => {
  const id = parseId(c.req.param("id"));
  if (id === null) return c.json({ error: "invalid_id" }, 400);
  const body = reviewRequestSchema.safeParse(
    await c.req.json().catch(() => null),
  );
  if (!body.success) return invalidRequest(c, body.error);

  const result = await recordReview(
    c.env.DB_PRIVATE,
    id,
    body.data,
    new Date().toISOString(),
  );
  switch (result.status) {
    case "not_found":
      return c.json({ error: "not_found" }, 404);
    case "not_reviewable":
      return c.json(
        { error: "not_reviewable", analysisStatus: result.analysisStatus },
        409,
      );
    case "unchanged":
      return c.json({ error: "no_change", state: result.state }, 409);
    case "recorded":
      return c.json(
        { review: result.action, reviewState: result.action.state },
        201,
      );
  }
});

reviewRoutes.get("/analyses/:id/reviews", async (c) => {
  const id = parseId(c.req.param("id"));
  if (id === null) return c.json({ error: "invalid_id" }, 400);
  const history = await listReviewHistory(c.env.DB_PRIVATE, id);
  return history
    ? c.json({ reviewState: history.currentState, reviews: history.actions })
    : c.json({ error: "not_found" }, 404);
});

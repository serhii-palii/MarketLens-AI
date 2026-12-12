// FILE: api/src/schedule-routes.ts
// Owner-only status of scheduled monitoring: run outcomes, cut-off runs, and what is waiting.
import { Hono } from "hono";
import type { AppEnv } from "./owner-auth";
import {
  DEFAULT_STATUS_WINDOW_HOURS,
  MAX_STATUS_WINDOW_HOURS,
  getScheduleStatus,
} from "./scheduled";

export const scheduleRoutes = new Hono<AppEnv>();

scheduleRoutes.get("/schedule/status", async (c) => {
  const text = c.req.query("hours");
  const hours = text === undefined ? DEFAULT_STATUS_WINDOW_HOURS : Number(text);
  if (!Number.isInteger(hours) || hours < 1 || hours > MAX_STATUS_WINDOW_HOURS)
    return c.json(
      { error: "invalid_hours", max: MAX_STATUS_WINDOW_HOURS },
      400,
    );
  return c.json({
    status: await getScheduleStatus(c.env.DB_PRIVATE, c.env, new Date(), hours),
  });
});

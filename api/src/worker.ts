// FILE: api/src/worker.ts
// Worker entry point exposing the HTTP handler and the cron handler.
import { app } from "./api-routes";
import { runScheduledTick } from "./scheduled";

export default {
  fetch: app.fetch,
  async scheduled(_controller, env) {
    const result = await runScheduledTick(env);
    // One line per tick; it carries page and change numbers and outcome names only.
    console.log(JSON.stringify({ event: "scheduled_tick", ...result }));
  },
} satisfies ExportedHandler<Env>;

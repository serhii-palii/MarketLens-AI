// FILE: api/src/ambient-types.d.ts
// Type declarations for secret bindings and for SQL files imported as raw text in tests.

// Secret bindings are set outside wrangler.jsonc (local .dev.vars file or deployed Worker secrets).
interface Env {
  OWNER_ACCESS_KEY: string;
  SESSION_SECRET: string;
  // Optional settings: the model to use (see MODELS in analysis-agent.ts) and the daily AI budget in neurons.
  AI_MODEL?: string;
  AI_DAILY_NEURON_CAP?: string;
  // Scheduled monitoring runs only when this is "on" (unset or any other value turns it off).
  SCHEDULED_CHECKS?: string;
}

declare module "*.sql?raw" {
  const content: string;
  export default content;
}

// FILE: web/vite.config.ts
// Build, dev-server, and test configuration for the frontend.
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // Forwards API calls to the local Worker so the browser sees a single origin, as in production.
    proxy: { "/api": "http://localhost:8787" },
  },
  test: {
    environment: "jsdom",
    restoreMocks: true,
    unstubGlobals: true,
  },
});

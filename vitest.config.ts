import { defineConfig } from "vitest/config";
export default defineConfig({
  // `.test.tsx` carries the React rendering tests, which assert that a real MCP
  // tool result reaches the interface with the right numbers and labels.
  test: {
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
    // The sweeps over hundreds of plans take about five times as long on the CI.
    testTimeout: process.env.CI ? 60_000 : 15_000,
    // A real Postgres for the database tests; see tests/setup/postgres.ts.
    globalSetup: ["tests/setup/postgres.ts"],
  },
});

import { defineConfig } from "vitest/config";

// Step Functions TestState tests only (`npm run test:sfn`). Unlike vitest.config.ts this
// has no setup file: the no-network, no-credentials guard would block the real API calls.
export default defineConfig({
  test: {
    include: ["**/*.sfn.spec.ts"],
    exclude: ["node_modules/**", "dist/**"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});

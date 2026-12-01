import { defineConfig } from "vitest/config";

// Step Functions TestState tests only (`npm run test:sfn`). They call the real API.
export default defineConfig({
  test: {
    include: ["tests/**/*.sfn.spec.ts"],
    exclude: ["node_modules/**", "dist/**"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});

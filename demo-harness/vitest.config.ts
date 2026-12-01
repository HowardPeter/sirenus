import { defineConfig } from "vitest/config";

// Unit tests only. TestState tests (*.sfn.spec.ts) need AWS credentials: `npm run test:sfn`.
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    exclude: ["node_modules/**", "dist/**"],
  },
});

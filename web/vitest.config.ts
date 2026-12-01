import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  // Light_Flag: on by default in tests; tests for the off case stub the single flag read.
  // Phone_Flag: same rule; tests for the off case stub the constant.
  define: { __SIRENUS_VIRTUAL_LIGHT__: "true", __SIRENUS_VIRTUAL_PHONE__: "true" },
  test: {
    environment: "jsdom",
    globals: true,
    include: ["tests/**/*.test.{ts,tsx}", "virtual/**/*.test.{ts,tsx}"],
    setupFiles: ["tests/support/setup.ts"],
  },
});

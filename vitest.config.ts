import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    env: {
      DATABASE_URL: "file:./test.db",
      JWT_SECRET: "test-jwt-secret",
      WEBHOOK_SECRET: "test-webhook-secret",
      NODE_ENV: "test",
    },
    hookTimeout: 60_000,
    exclude: ["**/node_modules/**", "**/dist/**"],
    testTimeout: 30_000,
  },
});

import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    globals: true,
    // ~11 jsdom workers on 12 cores push load past 100 and the Code Trail waitFor tests time out (TW1).
    // Vitest 2 needs minWorkers too: alone, maxWorkers below the default minWorkers throws a RangeError.
    minWorkers: 1,
    maxWorkers: 4,
    include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.ts", "packages/protocol/**/*.test.ts"],
  },
});

// @vitest-environment node
import { describe, expect, it } from "vitest";
import config from "../vitest.config";

describe("vitest.config.ts", () => {
  it("tw1_workers_capped", () => {
    expect(config.test?.minWorkers).toBe(1);
    expect(config.test?.maxWorkers).toBe(4);
  });
});

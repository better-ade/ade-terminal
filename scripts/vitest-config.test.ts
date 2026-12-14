// @vitest-environment node
import { describe, expect, it } from "vitest";
import { getConfig } from "@testing-library/react";
import config from "../vitest.config";

describe("vitest.config.ts", () => {
  it("tw1_workers_capped", () => {
    expect(config.test?.minWorkers).toBe(1);
    expect(config.test?.maxWorkers).toBe(4);
  });

  it("tf1_room_for_a_slow_runner", () => {
    // The setup file ran for this test file too, so this is what waitFor and findBy use.
    expect(getConfig().asyncUtilTimeout).toBe(5000);
    expect(config.test?.testTimeout).toBeGreaterThan(2 * 5000);
  });
});

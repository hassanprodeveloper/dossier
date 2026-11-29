import { describe, expect, it } from "vitest";

import { backendFor, DEFAULT_CONFIG, intelConfigSchema } from "./config";

describe("the module's settings", () => {
  it("start switched off, with the spec's defaults", () => {
    expect(DEFAULT_CONFIG).toMatchObject({
      enabled: false,
      threshold: 100,
      hours: [9, 21],
      timeZone: "Asia/Karachi",
      staleDays: 30,
      filters: { remote: true, onsitePlaces: ["Lahore"], employmentTypes: ["full-time", "part-time"] },
      backend: { default: "dossier", perTask: {} },
    });
  });

  it("fill in what a saved value lacks, so an older save still reads", () => {
    const parsed = intelConfigSchema.parse({ enabled: true, threshold: 70 });
    expect(parsed.enabled).toBe(true);
    expect(parsed.threshold).toBe(70);
    expect(parsed.limits.sourceRequestsPerDay).toBe(6);
  });

  it("refuse a threshold or hour out of range", () => {
    expect(intelConfigSchema.safeParse({ threshold: 101 }).success).toBe(false);
    expect(intelConfigSchema.safeParse({ hours: [24] }).success).toBe(false);
    expect(intelConfigSchema.safeParse({ hours: [] }).success).toBe(false);
  });

  it("give a task its own backend over the default", () => {
    const config = intelConfigSchema.parse({ backend: { default: "dossier", perTask: { "company-research": "claude-cli" } } });
    expect(backendFor(config, "company-research")).toBe("claude-cli");
    expect(backendFor(config, "learning-path")).toBe("dossier");
  });
});

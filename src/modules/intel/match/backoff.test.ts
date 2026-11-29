import { describe, expect, it } from "vitest";

import { inBackoff, waitAfter } from "./backoff";

const NOW = new Date("2026-12-01T09:00:00Z");
const failed = (minutesAgo: number, failures: number, hash = "h") => ({ failures, failedAt: new Date(NOW.getTime() - minutesAgo * 60_000), failedHash: hash });

describe("the wait after a failed scoring", () => {
  it("doubles with each failure, up to a day", () => {
    expect([1, 2, 3, 4].map((failures) => waitAfter(failures) / 60_000)).toEqual([30, 60, 120, 240]);
    expect(waitAfter(20) / 60_000).toBe(1440);
  });

  it("holds a job on the text that failed, until its wait is over", () => {
    expect(inBackoff(failed(10, 1), "h", NOW)).toBe(true);
    expect(inBackoff(failed(31, 1), "h", NOW)).toBe(false);
    expect(inBackoff(failed(31, 2), "h", NOW)).toBe(true);
  });

  it("never holds a job with no failures, no match, or new text", () => {
    expect(inBackoff(undefined, "h", NOW)).toBe(false);
    expect(inBackoff({ failures: 0, failedAt: null, failedHash: "" }, "h", NOW)).toBe(false);
    expect(inBackoff(failed(1, 5, "old"), "new", NOW)).toBe(false);
  });
});

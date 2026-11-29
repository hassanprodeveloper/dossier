import { describe, expect, it } from "vitest";

import { CATCH_UP_MS, dueSlot } from "./schedule";

// 09:00 and 21:00 in Karachi (UTC+5) are 04:00 and 16:00 UTC.
const hours = [9, 21];
const zone = "Asia/Karachi";

describe("the fetch slots", () => {
  it("are due from their hour, and not before", () => {
    expect(dueSlot(new Date("2026-12-01T03:59:00Z"), hours, zone)).toBeNull();
    expect(dueSlot(new Date("2026-12-01T04:00:00Z"), hours, zone)?.toISOString()).toBe("2026-12-01T04:00:00.000Z");
    expect(dueSlot(new Date("2026-12-01T16:30:00Z"), hours, zone)?.toISOString()).toBe("2026-12-01T16:00:00.000Z");
  });

  it("still run after downtime, within the catch-up window only", () => {
    const slot = new Date("2026-12-01T04:00:00Z");
    expect(dueSlot(new Date(slot.getTime() + CATCH_UP_MS), hours, zone)).toEqual(slot);
    expect(dueSlot(new Date(slot.getTime() + CATCH_UP_MS + 60_000), hours, zone)).toBeNull();
  });

  it("catch up across midnight: a 23:00 slot missed by a restart at 00:30 still runs", () => {
    // 23:00 in Karachi is 18:00 UTC; 00:30 the next day is 19:30 UTC.
    expect(dueSlot(new Date("2026-12-01T19:30:00Z"), [23], zone)?.toISOString()).toBe("2026-12-01T18:00:00.000Z");
    expect(dueSlot(new Date("2026-12-01T21:30:00Z"), [23], zone)).toBeNull();
  });

  it("follow the chosen time zone's day, not the server's", () => {
    // 20:00 UTC is already 01:00 the next day in Karachi: its 09:00 is the one that's coming, not past.
    expect(dueSlot(new Date("2026-12-01T20:00:00Z"), hours, zone)).toBeNull();
    expect(dueSlot(new Date("2026-12-02T04:10:00Z"), hours, zone)?.toISOString()).toBe("2026-12-02T04:00:00.000Z");
  });
});

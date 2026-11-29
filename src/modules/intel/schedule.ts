import "server-only";

import { addDays, dayOf } from "@/lib/calendar-view";
import { zonedTime } from "@/lib/google/slots";
import { logServerError } from "@/lib/log";
import { prisma } from "@/lib/prisma";

import { loadIntelConfig } from "./settings";
import { startRun } from "./start";

// The module's own timer, like the nightly backups and the job agent's: every
// minute it asks whether one of the day's fetch hours (two a day by default)
// has come, in the user's chosen time zone, and starts the run if none has
// started for it yet. Only right with one instance, as Dossier already is.

const EVERY_MS = 60 * 1000;
/** A fetch hour missed (the server was down) still runs this long after it. */
export const CATCH_UP_MS = 3 * 3_600_000;

/**
 * The start of the fetch slot that's due at `now`: the latest of today's
 * `hours` in `timeZone` that has come and isn't older than the catch-up
 * window; null when none is.
 */
export function dueSlot(now: Date, hours: readonly number[], timeZone: string): Date | null {
  // Yesterday's slots too, so a catch-up window reaches across midnight.
  const today = dayOf(now, timeZone);
  const slots = [addDays(today, -1), today]
    .flatMap((day) => {
      const [year, month, date] = day.split("-").map(Number);
      return hours.map((hour) => zonedTime(year!, month!, date!, hour, 0, timeZone));
    })
    .filter((slot) => slot <= now && now.getTime() - slot.getTime() <= CATCH_UP_MS)
    .toSorted((a, b) => b.getTime() - a.getTime());
  return slots[0] ?? null;
}

/** Starts the scheduled run if a slot is due and none started since it. Gives its job id, or null. */
async function startDueRun(now = new Date()): Promise<string | null> {
  const config = await loadIntelConfig();
  if (!config.enabled) return null;
  let slot: Date | null;
  try {
    slot = dueSlot(now, config.hours, config.timeZone);
  } catch {
    // A time zone that isn't one: nothing is due until it's fixed in the settings.
    return null;
  }
  if (!slot) return null;
  const since = await prisma.intelRun.count({ where: { trigger: "scheduled", startedAt: { gte: slot } } });
  if (since > 0) return null;
  return (await startRun("scheduled"))?.jobId ?? null;
}

const globalForIntel = globalThis as unknown as { intelTimer?: ReturnType<typeof setInterval> };

/** After a restart, a run still marked running was cut off with the process. */
async function recoverInterruptedRuns(): Promise<number> {
  const { count } = await prisma.intelRun.updateMany({
    where: { status: "running" },
    data: { status: "failed", error: "Dossier restarted before this run finished.", finishedAt: new Date() },
  });
  return count;
}

/** Starts the timer (once, whatever the reloads); a no-op until the module is switched on. */
export function startIntelSchedule(): void {
  if (globalForIntel.intelTimer) return;
  const tick = () => startDueRun().catch((error: unknown) => logServerError("intel schedule", error));
  globalForIntel.intelTimer = setInterval(tick, EVERY_MS);
  globalForIntel.intelTimer.unref?.();
  // The first check waits for the runs the last process left marked running to be cleared, so one isn't mistaken for a live one.
  void recoverInterruptedRuns()
    .catch((error: unknown) => logServerError("intel schedule", error))
    .then(tick);
}

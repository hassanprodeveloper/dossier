import "server-only";

import { prisma } from "@/lib/prisma";

const DAY_MS = 86_400_000;

/** Requests to `source` in the last 24 hours, from the module's own ledger (the job agent's quota is separate). */
export async function requestsInLastDay(source: string, now = new Date()): Promise<number> {
  return prisma.intelSourceBudget.count({ where: { source, at: { gt: new Date(now.getTime() - DAY_MS) } } });
}

/** Whether `source` may be asked once more now, under `limit` requests per rolling 24 hours. */
export async function mayAsk(source: string, limit: number, now = new Date()): Promise<boolean> {
  return (await requestsInLastDay(source, now)) < limit;
}

/** Counts a request before it's sent, so a failed one counts too. */
export async function recordRequest(source: string, now = new Date()): Promise<void> {
  await prisma.intelSourceBudget.create({ data: { source, at: now } });
}

/** Forgets requests older than a day, which no longer count. */
export async function pruneBudget(now = new Date()): Promise<void> {
  await prisma.intelSourceBudget.deleteMany({ where: { at: { lte: new Date(now.getTime() - 2 * DAY_MS) } } });
}

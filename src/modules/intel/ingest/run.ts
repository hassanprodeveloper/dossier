import "server-only";

import { logServerError } from "@/lib/log";
import { prisma } from "@/lib/prisma";

import type { IntelConfig } from "../config";
import { closeStale, placeJob, type Placement, type RawJob, type Tiebreak } from "../pool/group";
import { loadIntelConfig } from "../settings";
import { pruneBudget } from "./budget";
import { fetchPortals, type PortalOutcome } from "./portals";

/** The stages of a run, in order; each one's time is kept on the run. */
export type Stage = "ingest" | "group" | "match" | "research" | "gaps" | "aggregate" | "path";

/** Adds one stage's milliseconds to the run's timings. */
async function recordTiming(runId: string, stage: Stage, ms: number): Promise<void> {
  const run = await prisma.intelRun.findUnique({ where: { id: runId }, select: { timings: true } });
  const timings = (run?.timings ?? {}) as Record<string, number>;
  await prisma.intelRun.update({ where: { id: runId }, data: { timings: { ...timings, [stage]: Math.round((timings[stage] ?? 0) + ms) } } });
}

/** Times `work`, keeps its time on the run under `stage`. */
export async function timed<T>(runId: string, stage: Stage, work: () => Promise<T>): Promise<T> {
  const started = performance.now();
  try {
    return await work();
  } finally {
    await recordTiming(runId, stage, performance.now() - started).catch(() => {});
  }
}

/** What placing listings gave, for one source. */
type Counts = { created: number; duplicate: number; failed: number };

/** Puts listings in the pool, counting by source; one that fails to place is counted, not fatal. */
async function placeAll(jobs: readonly RawJob[], { now, tiebreak, signal, staleDays }: { now: Date; tiebreak?: Tiebreak; signal?: AbortSignal; staleDays?: number }): Promise<{ bySource: Map<string, Counts>; updated: Set<string>; created: Set<string> }> {
  const bySource = new Map<string, Counts>();
  const updated = new Set<string>();
  const created = new Set<string>();
  for (const job of jobs) {
    signal?.throwIfAborted();
    const counts = bySource.get(job.source) ?? { created: 0, duplicate: 0, failed: 0 };
    bySource.set(job.source, counts);
    try {
      const { placement, jobId, changed }: { placement: Placement; jobId: string; changed: boolean } = await placeJob(job, { now, tiebreak, staleDays });
      if (placement === "created") {
        counts.created++;
        created.add(jobId);
      } else {
        counts.duplicate++;
        // A job some listing changed, or reopened, is updated; one merely seen again isn't.
        if (changed) updated.add(jobId);
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      logServerError("intel place", error);
      counts.failed++;
    }
  }
  for (const id of created) updated.delete(id);
  return { bySource, updated, created };
}

/** What a fetch changed in the pool: the events that follow it are about these ids. */
export type IngestResult = { created: string[]; updated: string[]; closed: string[]; sources: number; failedSources: number };

/**
 * The fetch and grouping of a run: every source is asked (one that fails
 * doesn't fail the run), each listing is placed in the pool exactly once,
 * and jobs nobody lists any more are closed. Every source's counts are
 * logged on the run.
 */
export async function ingest(runId: string, { config, signal, now = new Date(), tiebreak, extraSources }: { config?: IntelConfig; signal?: AbortSignal; now?: Date; tiebreak?: Tiebreak; extraSources?: (config: IntelConfig, signal?: AbortSignal, runId?: string | null) => Promise<{ jobs: RawJob[]; outcomes: PortalOutcome[] }> } = {}): Promise<IngestResult> {
  signal?.throwIfAborted();
  const settings = config ?? (await loadIntelConfig());
  const gathered = await timed(runId, "ingest", async () => {
    const [portals, sites] = await Promise.all([fetchPortals(settings, { signal, now }), extraSources ? extraSources(settings, signal, runId) : Promise.resolve({ jobs: [] as RawJob[], outcomes: [] as PortalOutcome[] })]);
    return { jobs: [...portals.jobs, ...sites.jobs], outcomes: [...portals.outcomes, ...sites.outcomes] };
  });
  const placed = await timed(runId, "group", async () => {
    const result = await placeAll(gathered.jobs, { now, tiebreak, signal, staleDays: settings.staleDays });
    const closed = await closeStale(settings.staleDays, now);
    return { ...result, closed };
  });
  for (const outcome of gathered.outcomes) {
    const counts = placed.bySource.get(outcome.source) ?? { created: 0, duplicate: 0, failed: 0 };
    await prisma.intelRunSource.create({
      data: { runId, source: outcome.source, label: outcome.label, status: outcome.status, fetched: outcome.fetched, created: counts.created, duplicate: counts.duplicate, failed: counts.failed, error: outcome.error, finishedAt: new Date() },
    });
  }
  // A source that returned listings under another name (a portal's postings are listed under the portal that found them first).
  for (const [source, counts] of placed.bySource) {
    if (gathered.outcomes.some((outcome) => outcome.source === source)) continue;
    await prisma.intelRunSource.create({ data: { runId, source, label: source, status: "done", fetched: counts.created + counts.duplicate + counts.failed, created: counts.created, duplicate: counts.duplicate, failed: counts.failed, finishedAt: new Date() } });
  }
  await pruneBudget(now).catch(() => {});
  return {
    created: [...placed.created],
    updated: [...placed.updated],
    closed: placed.closed,
    sources: gathered.outcomes.length,
    failedSources: gathered.outcomes.filter((outcome) => outcome.status === "failed").length,
  };
}

/** Starts a run's record. */
export async function createRun(trigger: "scheduled" | "manual", now = new Date()): Promise<string> {
  return (await prisma.intelRun.create({ data: { trigger, timings: {}, startedAt: now }, select: { id: true } })).id;
}

/** Ends a run's record with its totals from the call log. */
export async function finishRun(runId: string, outcome: { status: "done" | "failed" | "cancelled"; error?: string | null }): Promise<void> {
  const sum = await prisma.intelLlmCall.aggregate({ where: { runId }, _count: { _all: true }, _sum: { inputTokens: true, outputTokens: true } });
  await prisma.intelRun.update({
    where: { id: runId },
    data: { status: outcome.status, error: outcome.error ?? null, finishedAt: new Date(), llmCalls: sum._count._all, tokens: (sum._sum.inputTokens ?? 0) + (sum._sum.outputTokens ?? 0) },
  });
}

/**
 * The module keeps profile ids as plain ids (it has no relation to Dossier's
 * tables), so a profile deleted in Dossier leaves its matches and paths here.
 * Gives how many rows it removed.
 */
export async function pruneOrphans(): Promise<number> {
  const profiles = (await prisma.profile.findMany({ select: { id: true } })).map((profile) => profile.id);
  const matches = await prisma.intelMatch.deleteMany({ where: { profileId: { notIn: profiles } } });
  const paths = await prisma.intelLearningPath.deleteMany({ where: { profileId: { notIn: profiles } } });
  return matches.count + paths.count;
}

/** How long the module keeps its run logs and the searches it made in Dossier's library. */
const KEEP_RUNS_DAYS = 90;
const KEEP_SEARCHES_DAYS = 30;

/**
 * Old logs go: runs (with their per-source counts) and language-model calls
 * after 90 days, the searches a run made in Dossier's library (marked
 * "Job intelligence", so Positions' lists don't show them) after 30. The
 * postings those searches found are Dossier's, and stay.
 */
export async function pruneOld(now = new Date()): Promise<number> {
  const days = (count: number) => new Date(now.getTime() - count * 86_400_000);
  const runs = await prisma.intelRun.deleteMany({ where: { startedAt: { lt: days(KEEP_RUNS_DAYS) } } });
  const calls = await prisma.intelLlmCall.deleteMany({ where: { createdAt: { lt: days(KEEP_RUNS_DAYS) } } });
  const searches = await prisma.postingSearch.deleteMany({ where: { agentSearchName: "Job intelligence", createdAt: { lt: days(KEEP_SEARCHES_DAYS) } } });
  return runs.count + calls.count + searches.count;
}

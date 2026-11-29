import "server-only";

import { prisma } from "@/lib/prisma";

import { companyKey, titleKey } from "./pool/text";

const PAGE_SIZE = 25;

export type RunRow = {
  id: string;
  trigger: string;
  status: string;
  startedAt: Date;
  finishedAt: Date | null;
  created: number;
  duplicate: number;
  failed: number;
  sources: number;
  llmCalls: number;
};

/** The latest runs, with their counts added up over their sources. */
export async function listRuns(limit = 30): Promise<RunRow[]> {
  const runs = await prisma.intelRun.findMany({ orderBy: { startedAt: "desc" }, take: limit, include: { sources: true } });
  return runs.map((run) => ({
    id: run.id,
    trigger: run.trigger,
    status: run.status,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    created: run.sources.reduce((sum, source) => sum + source.created, 0),
    duplicate: run.sources.reduce((sum, source) => sum + source.duplicate, 0),
    failed: run.sources.reduce((sum, source) => sum + source.failed, 0),
    sources: run.sources.length,
    llmCalls: run.llmCalls,
  }));
}

/** One run with each source's counts, its stage timings and its language-model calls. */
export async function loadRun(id: string) {
  const run = await prisma.intelRun.findUnique({ where: { id }, include: { sources: { orderBy: { source: "asc" } } } });
  if (!run) return null;
  const calls = await prisma.intelLlmCall.groupBy({ by: ["task", "backend"], where: { runId: id }, _count: { _all: true }, _sum: { durationMs: true, inputTokens: true, outputTokens: true } });
  const failedCalls = await prisma.intelLlmCall.count({ where: { runId: id, ok: false } });
  return {
    ...run,
    timings: (run.timings ?? {}) as Record<string, number>,
    calls: calls.map((call) => ({ task: call.task, backend: call.backend, count: call._count._all, ms: call._sum.durationMs ?? 0, tokens: (call._sum.inputTokens ?? 0) + (call._sum.outputTokens ?? 0) })),
    failedCalls,
  };
}

export type JobFilter = { status: "open" | "closed" | "all"; q: string; page: number };

/** A page of the pool, newest listings first. */
export async function listJobs({ status, q, page }: JobFilter) {
  // Both keys, since "acme ltd" is a company's key without its "ltd" and a title's with all its words.
  const [wantTitle, wantCompany] = [titleKey(q), companyKey(q)];
  const where = {
    ...(status === "all" ? {} : { status }),
    // On the stored keys (lower case, plain letters), so a search finds the same on PostgreSQL, where `contains` is case-sensitive, and SQLite.
    ...(wantTitle ? { OR: [{ titleKey: { contains: wantTitle } }, { companyKey: { contains: wantCompany || wantTitle } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.intelJob.findMany({ where, orderBy: { lastSeenAt: "desc" }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE, include: { postings: { select: { source: true, via: true } }, matches: { select: { score: true, failures: true, scoredHash: true } } } }),
    prisma.intelJob.count({ where }),
  ]);
  return {
    total,
    pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    jobs: rows.map((job) => ({
      id: job.id,
      title: job.title,
      company: job.company,
      place: job.place,
      remote: job.remote,
      employmentType: job.employmentType,
      status: job.status,
      lastSeenAt: job.lastSeenAt,
      sources: [...new Set(job.postings.map((posting) => posting.via || posting.source))],
      // A match that only ever failed to score (no hash, failures) isn't a score of 0.
      score: (() => {
        const scored = job.matches.filter((match) => !(match.failures > 0 && match.scoredHash === ""));
        return scored.length ? Math.max(...scored.map((match) => match.score)) : null;
      })(),
    })),
  };
}

/** A job with every listing of it. */
export async function loadJob(id: string) {
  const job = await prisma.intelJob.findUnique({ where: { id }, include: { postings: { orderBy: { firstSeenAt: "asc" } }, matches: true } });
  if (!job) return null;
  const companyRow = job.companyKey ? await prisma.intelCompany.findUnique({ where: { key: job.companyKey } }) : null;
  return { ...job, companyRow };
}

export type GapRow = { name: string; severity: "must" | "nice" };

/** A stored list of gaps, read leniently (what's stored is the module's own, but a hand-edited row mustn't break a page). */
export function gapsOf(value: unknown): GapRow[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): GapRow[] => {
    const { name, severity } = (entry ?? {}) as { name?: unknown; severity?: unknown };
    return typeof name === "string" ? [{ name, severity: severity === "must" ? "must" : "nice" }] : [];
  });
}

export const stringsOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : []);

/** The profile matching is done for: the one chosen, or the first. */
export async function matchProfileId(chosen: string | null): Promise<string> {
  const { profileIdOr } = await import("@/lib/profiles");
  return profileIdOr(chosen);
}

/** The listed matches (open jobs at or above the threshold), best first. */
export async function listMatched(profileId: string, limit = 100) {
  const rows = await prisma.intelMatch.findMany({
    where: { profileId, listedAt: { not: null }, job: { status: "open" } },
    orderBy: [{ score: "desc" }, { scoredAt: "desc" }],
    take: limit,
    include: { job: { include: { postings: { select: { via: true, source: true } } } } },
  });
  return rows.map((match) => ({
    jobId: match.jobId,
    score: match.score,
    title: match.job.title,
    company: match.job.company,
    place: match.job.place,
    remote: match.job.remote,
    employmentType: match.job.employmentType,
    sources: [...new Set(match.job.postings.map((posting) => posting.via || posting.source))],
    matched: stringsOf(match.matched),
    gaps: gapsOf(match.gaps),
    // A portal's posting can be saved in Positions; a site's can only be opened.
    canSave: match.job.postings.some((posting) => !posting.source.startsWith("site:")),
    listedAt: match.listedAt,
  }));
}

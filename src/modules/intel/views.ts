import "server-only";

import { prisma } from "@/lib/prisma";

export const PAGE_SIZE = 25;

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
  const where = {
    ...(status === "all" ? {} : { status }),
    ...(q ? { OR: [{ title: { contains: q } }, { company: { contains: q } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.intelJob.findMany({ where, orderBy: { lastSeenAt: "desc" }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE, include: { postings: { select: { source: true, via: true } }, matches: { select: { score: true } } } }),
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
      score: job.matches.length ? Math.max(...job.matches.map((match) => match.score)) : null,
    })),
  };
}

/** A job with every listing of it. */
export async function loadJob(id: string) {
  return prisma.intelJob.findUnique({ where: { id }, include: { postings: { orderBy: { firstSeenAt: "asc" } }, matches: true } });
}

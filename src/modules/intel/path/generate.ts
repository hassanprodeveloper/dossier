import "server-only";

import { skillKey } from "@/lib/demand-count";
import { prisma } from "@/lib/prisma";

import type { TaskLlm } from "../llm";
import { llmFor } from "../llm";
import { loadIntelConfig } from "../settings";
import { loadPoolJobs, profileSkillNames } from "../skills/aggregate";
import { marketTrends, rankGaps, snapshotRows, weeksUntil, type GapRank } from "../skills/rank";
import { httpFetcher, type Fetcher } from "../sites/fetchers";
import { pathAnswerSchema, pathStepsSchema, type PathStep } from "./schema";

/** The gaps a path is made of, and the ones it is based on: its top five, as a set. */
export const PATH_GAPS = 10;
export const BASIS_SIZE = 5;

/** The keys a path is based on: its top gaps, sorted, so the same five in another order are the same basis. */
export const basisOf = (gaps: readonly Pick<GapRank, "key">[]): string[] =>
  gaps
    .slice(0, BASIS_SIZE)
    .map((gap) => gap.key)
    .toSorted();

/** Whether the top gaps changed materially: a different set of the top five (a reshuffle inside them isn't). */
export const basisChanged = (before: readonly string[], after: readonly string[]): boolean => before.length !== after.length || before.some((key, index) => key !== after[index]);

const SYSTEM = `You write a learning path for a job seeker from real data about the jobs they're matched with. You are given the skills they lack, ranked by demand, with how many of their matched jobs ask for each, and the skills they already have. Order the skills in the order to learn them: what unlocks the most jobs first, and what builds on something else after it. Use only the skills in the list, named exactly. Give an honest effort estimate for each, and, only where you're sure of a real address, official documentation or a well-known course. Never state a figure that isn't in the data. Answer with JSON.`;

/** The model's answer made into steps: unknown skills dropped, the top gaps all present, what each unlocks counted from the data. */
export function stepsFrom(answer: { steps: { skill: string; why: string; effort: string; resources: { title: string; url: string }[] }[] }, gaps: readonly GapRank[], verified: ReadonlySet<string>): PathStep[] {
  const byKey = new Map(gaps.map((gap) => [gap.key, gap]));
  const seen = new Set<string>();
  const steps: PathStep[] = [];
  const unlocks = (gap: GapRank) => ({ count: gap.jobCount, mustCount: gap.mustCount, jobs: gap.jobs.slice(0, 5) });
  for (const step of answer.steps) {
    const key = skillKey(step.skill);
    const gap = byKey.get(key);
    if (!gap || seen.has(key)) continue;
    seen.add(key);
    steps.push({ skill: gap.name, key, why: step.why.trim(), effort: step.effort.trim(), resources: step.resources.filter((resource) => verified.has(resource.url)), unlocks: unlocks(gap) });
  }
  // A top gap the model left out still belongs on the path.
  for (const gap of gaps.slice(0, BASIS_SIZE)) {
    if (seen.has(gap.key)) continue;
    seen.add(gap.key);
    steps.push({ skill: gap.name, key: gap.key, why: `Asked for by ${gap.jobCount} of your matched ${gap.jobCount === 1 ? "job" : "jobs"}.`, effort: "", resources: [], unlocks: unlocks(gap) });
  }
  return steps;
}

export type PathResult = { generated: boolean; reason: "no-gaps" | "unchanged" | "generated"; id?: string };

/**
 * Generates the learning path from the pool's real figures, but only when
 * there's none yet or the top five gaps changed (or `force`): a fetch that
 * moves the ranking inside the same five doesn't spend a model call.
 */
export async function generatePath(
  profileId: string,
  { now = new Date(), force = false, llm, fetcher = httpFetcher, runId }: { now?: Date; force?: boolean; llm?: TaskLlm; fetcher?: Fetcher; runId?: string | null } = {},
): Promise<PathResult> {
  const jobs = await loadPoolJobs(profileId, now);
  const gaps = rankGaps(jobs, now).slice(0, PATH_GAPS);
  if (gaps.length === 0) return { generated: false, reason: "no-gaps" };
  const basis = basisOf(gaps);
  const latest = await prisma.intelLearningPath.findFirst({ where: { profileId }, orderBy: { generatedAt: "desc" } });
  if (!force && latest && !basisChanged(Array.isArray(latest.basedOn) ? (latest.basedOn as string[]) : [], basis)) return { generated: false, reason: "unchanged", id: latest.id };

  const config = await loadIntelConfig();
  const model = llm ?? (await llmFor("learning-path", { runId, config }));
  const mine = await profileSkillNames(profileId);
  const weeks = weeksUntil(now);
  const rising = marketTrends(snapshotRows(jobs, weeks, now), weeks).rising.slice(0, 8).map((trend) => trend.label);
  const answer = await model.run({
    system: SYSTEM,
    prompt: [
      `Skills they already have: ${mine.slice(0, 60).join(", ") || "none listed"}.`,
      `Skills they lack, by demand (jobs of ${jobs.filter((job) => job.listed).length} matched ones that ask for it; of those, how many call it a must-have):`,
      ...gaps.map((gap, index) => `${index + 1}. ${gap.name}: ${gap.jobCount} jobs, ${gap.mustCount} must-have. Examples: ${gap.jobs.slice(0, 3).map((job) => job.title).join("; ")}`),
      rising.length ? `Skills rising in the market overall: ${rising.join(", ")}.` : "",
    ]
      .filter(Boolean)
      .join("\n"),
    schema: pathAnswerSchema,
  });

  // A resource address stays only if the page can really be read.
  const verified = new Set<string>();
  for (const url of new Set(answer.steps.flatMap((step) => step.resources.map((resource) => resource.url))).values()) {
    if (verified.size >= 15) break;
    if (!/^https?:\/\//i.test(url)) continue;
    if ((await fetcher(url)).ok) verified.add(url);
  }
  const steps = pathStepsSchema.parse(stepsFrom(answer, gaps, verified));
  const created = await prisma.intelLearningPath.create({ data: { profileId, steps, summary: answer.summary.trim(), basedOn: basis, generatedAt: now }, select: { id: true } });
  return { generated: true, reason: "generated", id: created.id };
}

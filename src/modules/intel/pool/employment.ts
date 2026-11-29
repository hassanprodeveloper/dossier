import "server-only";

import { z } from "zod";

import { prisma } from "@/lib/prisma";

import type { TaskLlm } from "../llm";
import { contentHash } from "./text";

const answerSchema = z.object({
  jobs: z.array(z.object({ id: z.string(), type: z.enum(["full-time", "part-time", "contract", "internship", "unknown"]) })),
});

/** Jobs asked about in one call. */
const EMPLOYMENT_BATCH = 25;

/**
 * The fallback for a job whose posting doesn't say its employment type in
 * words the rules know: one call asks the model about up to 25 of the newest
 * ones in the pool, from their titles and the start of their texts. Only a clear answer
 * is kept; "unknown" stays unknown. Gives how many were settled.
 */
export async function classifyUnknownEmployment({ llm }: { llm: TaskLlm }): Promise<number> {
  // The newest open jobs of the whole pool whose type is still unknown, so what a run didn't reach, or was there before, gets its turn.
  const jobs = await prisma.intelJob.findMany({ where: { status: "open", employmentType: "unknown" }, orderBy: { firstSeenAt: "desc" }, take: EMPLOYMENT_BATCH });
  if (jobs.length === 0) return 0;
  const answer = await llm.run({
    system: "You read job postings and say whether each is full-time, part-time, a contract (including freelance and temporary), or an internship. If a posting doesn't make it clear, answer unknown: never guess. Answer with JSON.",
    prompt: jobs.map((job) => `id: ${job.id}\ntitle: ${job.title}\ntext: ${job.description.slice(0, 300).replace(/\s+/g, " ")}`).join("\n\n"),
    schema: answerSchema,
  });
  const known = new Map(jobs.map((job) => [job.id, job]));
  let settled = 0;
  for (const { id, type } of answer.jobs) {
    const job = known.get(id);
    if (!job || type === "unknown") continue;
    await prisma.intelJobPosting.updateMany({ where: { jobId: id, employmentType: "unknown" }, data: { employmentType: type } });
    await prisma.intelJob.update({ where: { id }, data: { employmentType: type, contentHash: contentHash({ ...job, employmentType: type }) } });
    settled++;
  }
  return settled;
}

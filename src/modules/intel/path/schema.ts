import { z } from "zod";

/** A learning path's step, as it's kept. What it unlocks is counted from the pool, never said by the model. */
export const pathStepSchema = z.object({
  skill: z.string(),
  /** The skill's key (the same skill is the same in every count). */
  key: z.string(),
  why: z.string(),
  /** An estimate in the model's words ("about two weeks"); shown as an estimate. */
  effort: z.string(),
  resources: z.array(z.object({ title: z.string(), url: z.url({ protocol: /^https?$/ }) })),
  unlocks: z.object({
    count: z.number().int(),
    mustCount: z.number().int(),
    jobs: z.array(z.object({ id: z.string(), title: z.string(), score: z.number() })),
  }),
});
export type PathStep = z.infer<typeof pathStepSchema>;

export const pathStepsSchema = z.array(pathStepSchema);

/** What the model answers: the order and the reasons, nothing it could make up about the data. */
export const pathAnswerSchema = z.object({
  summary: z.string().describe("Two or three sentences on the overall plan."),
  steps: z
    .array(
      z.object({
        skill: z.string().describe("Exactly as named in the list of gaps."),
        why: z.string().describe("Why this comes at this point, using only the figures given."),
        effort: z.string().describe("An estimate of the time for someone with the profile given, e.g. 'about two weeks'."),
        resources: z.array(z.object({ title: z.string(), url: z.string() })).max(3).describe("Official documentation or well-known courses, with real addresses; an empty list if you're not sure of one."),
      }),
    )
    .max(10),
});
export type PathAnswer = z.infer<typeof pathAnswerSchema>;

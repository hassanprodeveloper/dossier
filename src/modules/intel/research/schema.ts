import { z } from "zod";

// A company's profile, as the module keeps it. Every fact is a value with the
// pages it comes from, or it isn't there at all: a field without a source is
// "unknown", never filled in. Client-safe: the job page draws it.

export const sourceSchema = z.object({
  url: z.url({ protocol: /^https?$/ }),
  /** Whether the page was read and named the company; false when it couldn't be read (the claim stays, flagged). */
  verified: z.boolean(),
});
export type Source = z.infer<typeof sourceSchema>;

const fact = <T extends z.ZodType>(value: T) => z.object({ value, sources: z.array(sourceSchema).min(1) }).nullable();

export const companyProfileSchema = z.object({
  website: z.string(),
  overview: fact(z.string()),
  industry: fact(z.string()),
  products: fact(z.array(z.string())),
  size: fact(z.string()),
  funding: fact(z.string()),
  techStack: fact(z.array(z.string())),
  culture: fact(z.array(z.string())),
  redFlags: fact(z.array(z.string())),
  recentNews: z.array(z.object({ summary: z.string(), date: z.string(), sources: z.array(sourceSchema).min(1) })),
});
export type CompanyProfile = z.infer<typeof companyProfileSchema>;

export const FACT_FIELDS = [
  { key: "overview", label: "Overview" },
  { key: "industry", label: "Industry" },
  { key: "products", label: "Products" },
  { key: "size", label: "Size" },
  { key: "funding", label: "Funding and stage" },
  { key: "techStack", label: "Tech stack" },
  { key: "culture", label: "Culture" },
  { key: "redFlags", label: "Red flags" },
] as const;

/** What the model answers: flat, with plain URL lists, which the module then checks and turns into a profile. */
const claim = <T extends z.ZodType>(value: T) => z.object({ value, sourceUrls: z.array(z.string()) }).nullable();
export const researchAnswerSchema = z.object({
  website: z.string().describe("The company's own website address, or an empty string if you can't find it."),
  overview: claim(z.string()),
  industry: claim(z.string()),
  products: claim(z.array(z.string())),
  size: claim(z.string()),
  funding: claim(z.string()),
  techStack: claim(z.array(z.string())),
  culture: claim(z.array(z.string())),
  redFlags: claim(z.array(z.string())),
  recentNews: z.array(z.object({ summary: z.string(), date: z.string(), sourceUrls: z.array(z.string()) })).max(5),
});
export type ResearchAnswer = z.infer<typeof researchAnswerSchema>;

/** A stored profile, or null when it can't be read any more. */
export const profileOf = (stored: unknown): CompanyProfile | null => {
  const parsed = companyProfileSchema.safeParse(stored);
  return parsed.success ? parsed.data : null;
};

/** How long a profile is kept before it's researched again. */
export const REFRESH_DAYS = 30;

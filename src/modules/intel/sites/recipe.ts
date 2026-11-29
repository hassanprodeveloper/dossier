import { z } from "zod";

// What the module learns about a site you add: how to find its jobs. A recipe
// is data, never code: URLs, CSS selectors and a link pattern, checked here
// and run by extract.ts, so a recipe a model wrote can't do anything but read.

const selector = z.string().trim().min(1).max(200);
const optionalSelector = z.string().trim().max(200).default("");

export const STRATEGIES = [
  { id: "jsonld-page", label: "Structured data on the page", hint: "The page lists its jobs as schema.org JobPosting data" },
  { id: "jsonld-linked", label: "Structured data on each job's page", hint: "The page links to jobs, each of which has JobPosting data" },
  { id: "html-list", label: "A list in the page", hint: "Jobs are cards or rows, found by CSS selectors" },
  { id: "llm-extract", label: "Read by the model", hint: "The page's text is read by a language model on every fetch (uses the AI limits)" },
] as const;
export const strategySchema = z.enum(["jsonld-page", "jsonld-linked", "html-list", "llm-extract"]);

export const siteRecipeSchema = z.object({
  version: z.literal(1).default(1),
  strategy: strategySchema,
  /** Pages that list the jobs. Page 1 of a paginated list; the rest are made from `pagination`. */
  listUrls: z.array(z.url({ protocol: /^https?$/ })).min(1).max(5),
  /** More pages of the same list: its URL gets `?param=n` (or the template, with `{page}`). */
  pagination: z
    .object({
      /** A query parameter, or a URL template containing {page}. */
      param: z.string().trim().min(1).max(200),
      /** The number the second page has: 2 for most sites, 1 for those that count from zero. */
      from: z.number().int().min(0).max(100).default(2),
      maxPages: z.number().int().min(1).max(5).default(3),
    })
    .nullable()
    .default(null),
  /** For "html-list": each job's card, and where its parts are inside it (empty: the card itself). */
  item: z
    .object({
      selector,
      title: optionalSelector,
      link: optionalSelector,
      company: optionalSelector,
      location: optionalSelector,
      description: optionalSelector,
    })
    .nullable()
    .default(null),
  /** For "jsonld-linked": which links are job pages. Text the address must contain, with * for "anything but a slash": "/jobs/*". Never a regular expression: a model writes it, and a pattern can freeze the server. */
  linkPattern: z
    .string()
    .trim()
    .max(200)
    .refine((pattern) => (pattern.match(/\*/g) ?? []).length <= 3, "Use at most three * wildcards.")
    .default(""),
  /** The text of a job's own page, when a card has only a title: its selector. */
  detailSelector: z.string().trim().max(200).default(""),
  /** For when the page doesn't name them. */
  defaults: z.object({ company: z.string().max(200).default(""), location: z.string().max(200).default(""), remote: z.boolean().nullable().default(null) }).default({ company: "", location: "", remote: null }),
  /** How the pages are fetched. "opencli" reads them in your browser, through OpenCLI; only the model strategy can use its text. */
  fetchWith: z.enum(["http", "opencli"]).default("http"),
});
export type SiteRecipe = z.output<typeof siteRecipeSchema>;

/** What a learned site's recipe gives for one job, before it's put in the pool. */
export type SiteJob = {
  title: string;
  url: string;
  company: string;
  place: string;
  remote: boolean | null;
  salary: string;
  employmentType: string;
  postedAt: Date | null;
  description: string;
  /** The site's own id for it, when it gives one. */
  externalId: string;
};

/** The listing pages a recipe asks for, page 1 first. */
export function listingPages(recipe: Pick<SiteRecipe, "listUrls" | "pagination">): string[] {
  const urls: string[] = [];
  for (const base of recipe.listUrls) {
    urls.push(base);
    const paging = recipe.pagination;
    if (!paging) continue;
    for (let page = paging.from; page < paging.from + paging.maxPages - 1; page++) {
      if (paging.param.includes("{page}")) urls.push(paging.param.replaceAll("{page}", String(page)));
      else {
        const url = new URL(base);
        url.searchParams.set(paging.param, String(page));
        urls.push(url.toString());
      }
    }
  }
  return [...new Set(urls)];
}

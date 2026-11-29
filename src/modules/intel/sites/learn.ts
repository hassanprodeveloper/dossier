import "server-only";

import { parse, type HTMLElement, type Node } from "node-html-parser";
import { z } from "zod";

import { logServerError } from "@/lib/log";

import { LlmError, type TaskLlm } from "../llm";
import { jobsFromJsonLd } from "./extract";
import type { Fetcher, Page } from "./fetchers";
import { jobsFromRead, pageJobsSchema, runRecipe, type TextReader } from "./run";
import { siteRecipeSchema, strategySchema, type SiteJob, type SiteRecipe } from "./recipe";

// Learning a site you add (the heart of "add a site by its address"): look at
// its page, work out how its jobs can be read, and prove it by reading them.
// A page that publishes schema.org JobPosting data needs no model at all.
// Otherwise a model proposes a recipe from a compact outline of the page, the
// recipe is run for real, and what it found (or why it found nothing) goes
// back to the model, for up to three tries; then the model-reads-the-text
// strategy is the last resort. Nothing is kept that didn't find a job.

export type LearnResult = { ok: true; recipe: SiteRecipe; name: string; notes: string; sample: SiteJob[] } | { ok: false; error: string };

/** What the model proposes: flat and complete, so every backend can fill it (no defaults, no nesting). */
export const proposalSchema = z.object({
  strategy: strategySchema,
  listUrls: z.array(z.string()).max(5),
  paginationParam: z.string().describe("A query parameter name (page) or a URL template with {page}; empty for no pagination."),
  paginationFrom: z.number().int().describe("The number of the second page; 2 for most sites."),
  paginationMaxPages: z.number().int(),
  itemSelector: z.string().describe("CSS selector of one job card or row (html-list); empty otherwise."),
  titleSelector: z.string().describe("Inside the card; empty means the card itself."),
  linkSelector: z.string().describe("The anchor to the job, inside the card; empty means the card's first link."),
  companySelector: z.string(),
  locationSelector: z.string(),
  descriptionSelector: z.string(),
  linkPattern: z.string().describe("For jsonld-linked: text the addresses of the job pages contain, with * for anything but a slash, e.g. /jobs/*. Not a regular expression."),
  detailSelector: z.string().describe("CSS selector of the text on a job's own page; empty if unknown."),
  defaultCompany: z.string(),
  defaultLocation: z.string(),
  companyName: z.string(),
  notes: z.string().describe("One or two sentences: what you saw and why you chose this."),
});
export type Proposal = z.infer<typeof proposalSchema>;

/** The hosts of the page itself and of the links in it: the only places a recipe's list addresses may point. */
function hostsOf(html: string | null, pageUrl: string): Set<string> {
  const bare = (host: string) => host.toLowerCase().replace(/\.+$/, "").replace(/^www\./, "");
  const hosts = new Set([bare(new URL(pageUrl).hostname)]);
  if (html) {
    for (const anchor of parse(html).querySelectorAll("a[href]")) {
      try {
        hosts.add(bare(new URL(anchor.getAttribute("href") ?? "", pageUrl).hostname));
      } catch {
        // Not an address.
      }
    }
  }
  return hosts;
}

function recipeFrom(proposal: Proposal, pageUrl: string, fetchWith: "http" | "opencli", allowedHosts?: ReadonlySet<string>): SiteRecipe | string {
  if (allowedHosts) {
    const bare = (host: string) => host.toLowerCase().replace(/\.+$/, "").replace(/^www\./, "");
    for (const address of [...proposal.listUrls, ...(proposal.paginationParam.includes("{page}") ? [proposal.paginationParam] : [])]) {
      let host: string;
      try {
        host = bare(new URL(address).hostname);
      } catch {
        return `"${address}" isn't a web address.`;
      }
      if (!allowedHosts.has(host)) return `"${address}" isn't on the page's own site or among its links. List addresses may only be the page itself or links shown in it.`;
    }
  }
  const result = siteRecipeSchema.safeParse({
    strategy: proposal.strategy,
    listUrls: proposal.listUrls.length > 0 ? proposal.listUrls : [pageUrl],
    pagination: proposal.paginationParam ? { param: proposal.paginationParam, from: proposal.paginationFrom, maxPages: Math.min(5, Math.max(1, proposal.paginationMaxPages)) } : null,
    item: proposal.itemSelector
      ? { selector: proposal.itemSelector, title: proposal.titleSelector, link: proposal.linkSelector, company: proposal.companySelector, location: proposal.locationSelector, description: proposal.descriptionSelector }
      : null,
    linkPattern: proposal.linkPattern,
    detailSelector: proposal.detailSelector,
    defaults: { company: proposal.defaultCompany || proposal.companyName, location: proposal.defaultLocation, remote: null },
    fetchWith,
  });
  return result.success ? result.data : z.prettifyError(result.error);
}

// ── What the model is shown ─────────────────────────────────────────────────

const SKIP = new Set(["script", "style", "noscript", "svg", "iframe", "link", "meta", "head", "template", "path"]);
const OUTLINE_LIMIT = 14_000;
const KEEP_ATTRIBUTES = ["id", "class", "href", "itemprop", "data-testid", "role"];

/** A page as a compact outline: tags with their ids, classes and links, short texts, and repeats folded ("… 12 more like this"). */
export function outline(html: string): string {
  const root = parse(html);
  const lines: string[] = [];
  let size = 0;
  const push = (line: string) => {
    if (size > OUTLINE_LIMIT) return;
    lines.push(line);
    size += line.length + 1;
  };
  const signature = (element: HTMLElement) => `${element.tagName}.${(element.getAttribute("class") ?? "").split(/\s+/).toSorted().join(".")}`;
  const walk = (node: Node, depth: number) => {
    if (depth > 14 || size > OUTLINE_LIMIT) return;
    const element = node as HTMLElement;
    if (!element.tagName) {
      const text = node.text.replace(/\s+/g, " ").trim();
      if (text) push(`${"  ".repeat(depth)}“${text.slice(0, 90)}”`);
      return;
    }
    const tag = element.tagName.toLowerCase();
    if (SKIP.has(tag)) return;
    const attributes = KEEP_ATTRIBUTES.flatMap((name) => {
      const value = element.getAttribute(name);
      return value ? [`${name}="${value.slice(0, 80)}"`] : [];
    });
    push(`${"  ".repeat(depth)}<${tag}${attributes.length ? ` ${attributes.join(" ")}` : ""}>`);
    const seen = new Map<string, number>();
    for (const child of element.childNodes) {
      const childElement = child as HTMLElement;
      if (childElement.tagName) {
        const key = signature(childElement);
        const count = (seen.get(key) ?? 0) + 1;
        seen.set(key, count);
        // Three of a kind show how it's built; the rest are only counted.
        if (count > 3) {
          if (count === 4) push(`${"  ".repeat(depth + 1)}… more <${childElement.tagName.toLowerCase()}> like the ones above`);
          continue;
        }
      }
      walk(child, depth + 1);
    }
  };
  const body = root.querySelector("body") ?? root;
  walk(body, 0);
  return lines.join("\n");
}

function pageTitle(html: string): string {
  return (parse(html).querySelector("title")?.text ?? "").replace(/\s+/g, " ").trim();
}

const SYSTEM = `You work out how to read the job listings on one website, for a job-search tool. You are shown a page's outline (tags, ids, classes, links and short texts, with repeated elements folded) and its address. Answer with a recipe as JSON.

Strategies:
- "jsonld-page": the page itself carries schema.org JobPosting data. (The tool already checked this; don't choose it.)
- "jsonld-linked": the page links to a job page per job, and those pages carry JobPosting data. Give linkPattern.
- "html-list": jobs are cards or rows on the page. Give itemSelector (one card) and selectors inside it. Use only classes, ids and tags that appear in the outline.
- "llm-extract": use only if the page has job listings that no selector can read (for example text in no repeating structure).

Rules: listUrls are the page's own address or addresses that appear in the page, never invented. Prefer the most specific, stable selectors. Leave a selector empty when you don't know it. Don't guess a pagination parameter you can't see in the links.`;

function userPrompt(url: string, title: string, shown: string, feedback: string[]): string {
  return [
    `Address: ${url}`,
    `Title: ${title}`,
    `Outline of the page:\n${shown}`,
    ...feedback.map((entry, index) => `Attempt ${index + 1} didn't work: ${entry}`),
    feedback.length ? "Propose a different recipe that fixes this." : "Propose the recipe.",
  ].join("\n\n");
}

/** The model reading a page's text for jobs, as the recipe's "llm-extract" strategy does on every fetch. */
export function textReader(llm: TaskLlm): TextReader {
  return async (text, url) => {
    const read = await llm.run({
      system: "You extract job listings from the text of a careers page. Only list jobs the text actually shows; never invent one. Answer with JSON.",
      prompt: `Page address: ${url}\n\nPage text:\n${text.slice(0, 30_000)}`,
      schema: pageJobsSchema,
    });
    return jobsFromRead(read, url);
  };
}

const PROPOSALS = 3;

/**
 * Learns how to read the jobs of `address`. `fetchers.http` is tried first;
 * `fetchers.opencli` (the user's browser) only when the plain page comes back
 * empty, which is what a JavaScript-drawn page does.
 */
export async function learnSite(
  address: string,
  { fetchers, llm, signal, step }: { fetchers: { http: Fetcher; opencli: Fetcher | null }; llm: TaskLlm; signal?: AbortSignal; step?: (name: string) => Promise<void> },
): Promise<LearnResult> {
  await step?.("Reading the page");
  let fetchWith: "http" | "opencli" = "http";
  let fetcher = fetchers.http;
  let first = await fetcher(address, signal);
  const thin = (page: Page) => page.text.length < 400;
  if ((!first.ok || thin(first.page)) && fetchers.opencli) {
    const viaBrowser = await fetchers.opencli(address, signal);
    if (viaBrowser.ok && (!first.ok || viaBrowser.page.text.length > first.page.text.length)) {
      first = viaBrowser;
      fetcher = fetchers.opencli;
      fetchWith = "opencli";
    }
  }
  if (!first.ok) return { ok: false, error: first.error };
  const { page } = first;
  if (thin(page)) return { ok: false, error: "The page has almost no text. If its jobs are drawn by JavaScript, set up OpenCLI in the settings so Dossier can read it in your browser." };

  const read = textReader(llm);
  const finish = async (recipe: SiteRecipe, name: string, notes: string): Promise<LearnResult> => {
    const run = await runRecipe(recipe, { fetch: fetcher, read, maxDetail: 5, signal });
    return run.jobs.length > 0 ? { ok: true, recipe, name, notes, sample: run.jobs.slice(0, 5) } : { ok: false, error: run.error ?? "No jobs were found." };
  };

  // Structured data needs no model.
  if (page.html && jobsFromJsonLd(page.html, page.url).length > 0) {
    await step?.("Checking its structured data");
    const recipe = siteRecipeSchema.parse({ strategy: "jsonld-page", listUrls: [page.url], fetchWith });
    const done = await finish(recipe, pageTitle(page.html).slice(0, 80), "The page publishes its jobs as structured data (schema.org JobPosting), so no model is needed to read it.");
    if (done.ok) return done;
  }

  const feedback: string[] = [];
  if (page.html) {
    const shown = outline(page.html);
    const title = pageTitle(page.html);
    for (let attempt = 0; attempt < PROPOSALS; attempt++) {
      signal?.throwIfAborted();
      await step?.(attempt === 0 ? "Working out how to read its jobs" : `Trying again (${attempt + 1} of ${PROPOSALS})`);
      let proposal: Proposal;
      try {
        proposal = await llm.run({ system: SYSTEM, prompt: userPrompt(page.url, title, shown, feedback), schema: proposalSchema });
      } catch (error) {
        if (error instanceof LlmError && error.kind !== "invalid-output") return { ok: false, error: error.message };
        feedback.push("Your answer wasn't valid JSON for the schema.");
        continue;
      }
      if (proposal.strategy === "llm-extract") break;
      const recipe = recipeFrom(proposal, page.url, fetchWith, hostsOf(page.html, page.url));
      if (typeof recipe === "string") {
        feedback.push(`The recipe was invalid: ${recipe.split("\n").slice(0, 3).join(" ")}`);
        continue;
      }
      await step?.("Checking it on the page");
      try {
        const run = await runRecipe(recipe, { fetch: fetcher, read, maxDetail: 5, signal });
        if (run.jobs.length > 0) return { ok: true, recipe, name: proposal.companyName || title.slice(0, 80), notes: proposal.notes, sample: run.jobs.slice(0, 5) };
        const matched = recipe.item && page.html ? safeCount(page.html, recipe.item.selector) : null;
        feedback.push(`It found no jobs. ${run.trace.join("; ")}${matched !== null ? ` The item selector "${recipe.item!.selector}" matched ${matched} elements.` : ""}`);
      } catch (error) {
        if (signal?.aborted) throw error;
        logServerError("intel learn", error);
        feedback.push("Running it failed.");
      }
    }
  }

  // Last resort: the model reads the page's text on every fetch.
  await step?.("Letting the model read the page");
  const fallback = siteRecipeSchema.parse({ strategy: "llm-extract", listUrls: [page.url], fetchWith });
  try {
    const done = await finish(fallback, pageTitle(page.html ?? "").slice(0, 80) || new URL(page.url).host, "No reliable structure was found, so the language model reads this page's text on every fetch. That uses the run's AI limits.");
    if (done.ok) return done;
    return { ok: false, error: `No jobs could be read from this page. ${feedback.at(-1) ?? done.error}`.trim() };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { ok: false, error: error instanceof LlmError ? error.message : "Reading the page failed." };
  }
}

function safeCount(html: string, selector: string): number {
  try {
    return parse(html).querySelectorAll(selector).length;
  } catch {
    return 0;
  }
}

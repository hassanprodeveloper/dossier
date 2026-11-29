import { describe, expect, it, vi } from "vitest";

import type { TaskLlm } from "../llm";
import type { Fetcher } from "./fetchers";
import { learnSite, outline, proposalSchema, type Proposal } from "./learn";
import { pageJobsSchema } from "./run";

const BASE = "https://careers.acme.example/jobs";
const filler = "Acme builds software for teams and has many open roles. ".repeat(12);

const page = (body: string, extra = "") => `<html><head><title>Careers at Acme</title>${extra}</head><body><p>${filler}</p>${body}</body></html>`;
const fetcherOf = (pages: Record<string, string>): Fetcher => async (url) =>
  url in pages ? { ok: true, page: { url, html: pages[url]!, text: pages[url]!.replace(/<[^>]+>/g, " ") } } : { ok: false, error: "Not found." };

const cards = `<ul>${[1, 2, 3, 4, 5].map((n) => `<li class="opening"><a class="go" href="/jobs/${n}"><span class="name">Role ${n}</span></a><em class="where">Lahore</em></li>`).join("")}</ul>`;

const proposal = (over: Partial<Proposal> = {}): Proposal => ({
  strategy: "html-list",
  listUrls: [BASE],
  paginationParam: "",
  paginationFrom: 2,
  paginationMaxPages: 1,
  itemSelector: "li.opening",
  titleSelector: ".name",
  linkSelector: "a.go",
  companySelector: "",
  locationSelector: ".where",
  descriptionSelector: "",
  linkPattern: "",
  detailSelector: "",
  defaultCompany: "Acme",
  defaultLocation: "",
  companyName: "Acme",
  notes: "A list of openings.",
  ...over,
});

/** A model that answers proposals from `proposals` in turn, and reads pages with `read`. */
function llmOf(proposals: Proposal[], read: () => object = () => ({ jobs: [] })) {
  const run = vi.fn(async (request: { schema: unknown; prompt: string }) => {
    if (request.schema === proposalSchema) return proposals.shift() ?? proposal({ strategy: "llm-extract" });
    if (request.schema === pageJobsSchema) return read();
    throw new Error("unexpected schema");
  });
  return { llm: { backend: "dossier", run } as unknown as TaskLlm, run };
}

describe("learning a site", () => {
  it("needs no model for a page that publishes JobPosting data", async () => {
    const ld = `<script type="application/ld+json">${JSON.stringify([{ "@type": "JobPosting", title: "Engineer", hiringOrganization: { name: "Acme" }, description: "Build." }])}</script>`;
    const { llm, run } = llmOf([]);
    const result = await learnSite(BASE, { fetchers: { http: fetcherOf({ [BASE]: page("", ld) }), opencli: null }, llm });
    expect(result).toMatchObject({ ok: true, recipe: { strategy: "jsonld-page" }, name: "Careers at Acme" });
    expect(run).not.toHaveBeenCalled();
  });

  it("takes a model's selectors once they find jobs, and tells it what went wrong before that", async () => {
    const { llm, run } = llmOf([proposal({ itemSelector: "div.nope" }), proposal()]);
    const result = await learnSite(BASE, { fetchers: { http: fetcherOf({ [BASE]: page(cards) }), opencli: null }, llm });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.recipe).toMatchObject({ strategy: "html-list", item: { selector: "li.opening" } });
    expect(result.sample.map((job) => job.title)).toEqual(["Role 1", "Role 2", "Role 3", "Role 4", "Role 5"]);
    expect(result.sample[0]).toMatchObject({ place: "Lahore", company: "Acme", url: "https://careers.acme.example/jobs/1" });
    expect(run).toHaveBeenCalledTimes(2);
    // The second attempt was told the first matched nothing.
    expect(run.mock.calls[1]![0].prompt).toMatch(/matched 0 elements/);
  });

  it("falls back to the model reading the text when no selector works, and keeps that only if it finds jobs", async () => {
    const wrong = proposal({ itemSelector: "div.nope" });
    const { llm } = llmOf([wrong, wrong, wrong], () => ({ jobs: [{ title: "Analyst", url: "/jobs/9", company: "Acme", location: "Remote", remote: true, employmentType: "full-time", description: "Analyse." }] }));
    const result = await learnSite(BASE, { fetchers: { http: fetcherOf({ [BASE]: page(cards) }), opencli: null }, llm });
    expect(result).toMatchObject({ ok: true, recipe: { strategy: "llm-extract" } });
    const empty = llmOf([wrong, wrong, wrong]);
    const failed = await learnSite(BASE, { fetchers: { http: fetcherOf({ [BASE]: page(cards) }), opencli: null }, llm: empty.llm });
    expect(failed.ok).toBe(false);
  });

  it("refuses an invalid recipe from the model and says why in the next prompt", async () => {
    const { llm, run } = llmOf([proposal({ listUrls: ["javascript:alert(1)"] }), proposal()]);
    const result = await learnSite(BASE, { fetchers: { http: fetcherOf({ [BASE]: page(cards) }), opencli: null }, llm });
    expect(result.ok).toBe(true);
    expect(run.mock.calls[1]![0].prompt).toMatch(/recipe was invalid/);
  });

  it("says so when a page has almost no text and there is no browser to try", async () => {
    const result = await learnSite(BASE, { fetchers: { http: fetcherOf({ [BASE]: "<html><body>Loading…</body></html>" }), opencli: null }, llm: llmOf([]).llm });
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/OpenCLI/);
  });

  it("reads a page the browser can see when plain HTTP got an empty shell", async () => {
    const shell = "<html><body><div id=app></div></body></html>";
    const rendered: Fetcher = async (url) => ({ ok: true, page: { url, html: null, text: `${filler}\nAnalyst — Lahore\nDesigner — Remote` } });
    const { llm } = llmOf([], () => ({ jobs: [{ title: "Analyst", url: "", company: "Acme", location: "Lahore", remote: false, employmentType: "unknown", description: "" }] }));
    const result = await learnSite(BASE, { fetchers: { http: fetcherOf({ [BASE]: shell }), opencli: rendered }, llm });
    expect(result).toMatchObject({ ok: true, recipe: { strategy: "llm-extract", fetchWith: "opencli" } });
  });

  it("reports a site that can't be read at all", async () => {
    const result = await learnSite(BASE, { fetchers: { http: fetcherOf({}), opencli: null }, llm: llmOf([]).llm });
    expect(result).toEqual({ ok: false, error: "Not found." });
  });
});

describe("a page's outline", () => {
  it("shows structure, drops scripts, and folds repeated elements", () => {
    const shown = outline(page(cards, "<script>evil()</script>"));
    expect(shown).toContain('class="opening"');
    expect(shown).not.toContain("evil");
    expect(shown).toMatch(/more <li> like the ones above/);
    expect(shown.match(/class="opening"/g)).toHaveLength(3);
  });
});

describe("addresses a recipe may read", () => {
  it("are the page's own site or links shown in it, never a host the model picked", async () => {
    const { llm, run } = llmOf([proposal({ listUrls: ["https://elsewhere.example/jobs"] }), proposal()]);
    const result = await learnSite(BASE, { fetchers: { http: fetcherOf({ [BASE]: page(cards) }), opencli: null }, llm });
    expect(result.ok).toBe(true);
    expect(run.mock.calls[1]![0].prompt).toMatch(/isn't on the page's own site/);
  });

  it("include a host the page links to, such as an applicant-tracking site", async () => {
    const ats = "https://boards.ats.example/acme";
    const html = page(`${cards}<a href="${ats}">All jobs</a>`);
    const { llm } = llmOf([proposal({ listUrls: [ats] })]);
    const result = await learnSite(BASE, { fetchers: { http: fetcherOf({ [BASE]: html, [ats]: page(cards) }), opencli: null }, llm });
    expect(result).toMatchObject({ ok: true, recipe: { listUrls: [ats] } });
  });
});

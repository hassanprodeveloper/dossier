import { describe, expect, it, vi } from "vitest";

import type { Fetcher } from "../sites/fetchers";
import { needsResearch, profileFromAnswer, researchCompany, verifyUrls } from "./company";
import type { ResearchAnswer } from "./schema";

const page = (text: string): Fetcher => async (url) => ({ ok: true, page: { url, html: null, text } });
const ACME = "https://acme.example/about";

const answer = (over: Partial<ResearchAnswer> = {}): ResearchAnswer => ({
  website: "https://acme.example",
  overview: { value: "Acme makes anvils.", sourceUrls: [ACME] },
  industry: { value: "Manufacturing", sourceUrls: [ACME] },
  products: null,
  size: { value: "200 people", sourceUrls: ["https://invented.example/size"] },
  funding: { value: "Series B", sourceUrls: [] },
  techStack: { value: ["Rust"], sourceUrls: ["not a url"] },
  culture: null,
  redFlags: null,
  recentNews: [{ summary: "Acme opened an office in Lahore.", date: "2026-11-01", sourceUrls: [ACME] }],
  ...over,
});

describe("checking a company's sources", () => {
  it("verifies a page that names the company; drops one that doesn't, one that fails to load and a non-address; flags only one Dossier chose not to open", async () => {
    const fetcher: Fetcher = async (url) => {
      if (url.includes("down.example")) return { ok: false, error: "The page answered with an error (404)." };
      if (url.includes("blocked.example")) return { ok: false, error: "blocked.example doesn't allow its pages to be read automatically.", refused: true };
      if (url.includes("invented-company.example")) return { ok: false, error: "robots.txt asks Dossier not to read this page, or couldn't be read." };
      return { ok: true, page: { url, html: null, text: url.includes("acme") ? "Welcome to Acme Corp" : "A page about something else" } };
    };
    const verdicts = await verifyUrls([ACME, "https://other.example/x", "https://down.example/y", "https://blocked.example/z", "https://invented-company.example/about", "ftp://acme.example", "nonsense"], "Acme Corp", fetcher);
    expect(verdicts.get(ACME)).toEqual({ url: ACME, verified: true });
    expect(verdicts.get("https://other.example/x")).toBeNull();
    // A 404 is what an invented link looks like.
    expect(verdicts.get("https://down.example/y")).toBeNull();
    expect(verdicts.get("https://blocked.example/z")).toEqual({ url: "https://blocked.example/z", verified: false });
    // A domain that doesn't exist looks like a robots.txt that can't be read: no source, not "not checked".
    expect(verdicts.get("https://invented-company.example/about")).toBeNull();
    expect(verdicts.get("ftp://acme.example")).toBeNull();
    expect(verdicts.get("nonsense")).toBeNull();
  });

  it("doesn't let a one-word name with no legal form match any page that has the word", async () => {
    const verdicts = await verifyUrls(["https://news.example/a", "https://global.example/b"], "Global", async (url) => ({ ok: true, page: { url, html: null, text: "A global market report." } }));
    expect(verdicts.get("https://news.example/a")).toBeNull();
    // On the company's own site the word is enough.
    expect(verdicts.get("https://global.example/b")).toEqual({ url: "https://global.example/b", verified: true });
  });

  it("needs the company's whole name on the page, not one word of it", async () => {
    const verdicts = await verifyUrls(["https://a.example/1", "https://a.example/2"], "Systems Limited", async (url) => ({ ok: true, page: { url, html: null, text: url.endsWith("1") ? "Enterprise systems and cloud software" : "Systems Limited, Lahore" } }));
    expect(verdicts.get("https://a.example/1")).toBeNull();
    expect(verdicts.get("https://a.example/2")).toEqual({ url: "https://a.example/2", verified: true });
  });

  it("checks each address once and no more than the limit; the rest lose their source", async () => {
    const fetcher = vi.fn(page("Acme"));
    const urls = Array.from({ length: 20 }, (_, i) => `https://acme.example/${i}`);
    const verdicts = await verifyUrls([...urls, ...urls], "Acme", fetcher);
    expect(fetcher).toHaveBeenCalledTimes(12);
    expect(verdicts.get("https://acme.example/19")).toBeNull();
  });
});

describe("a profile built from the model's answer", () => {
  it("keeps only what has a checked source: everything else is unknown", async () => {
    const verdicts = await verifyUrls([ACME, "https://invented.example/size", "not a url"], "Acme", async (url) => ({ ok: true, page: { url, html: null, text: url === ACME ? "Acme" : "unrelated" } }));
    const profile = profileFromAnswer(answer(), verdicts);
    expect(profile.overview).toEqual({ value: "Acme makes anvils.", sources: [{ url: ACME, verified: true }] });
    expect(profile.industry?.value).toBe("Manufacturing");
    // A source that doesn't name the company, no source at all, an invalid address: unknown.
    expect(profile.size).toBeNull();
    expect(profile.funding).toBeNull();
    expect(profile.techStack).toBeNull();
    expect(profile.products).toBeNull();
    expect(profile.recentNews).toEqual([{ summary: "Acme opened an office in Lahore.", date: "2026-11-01", sources: [{ url: ACME, verified: true }] }]);
    expect(profile.website).toBe("");
  });

  it("keeps the company's website only when it was opened and named the company, and a news date only when it is one", () => {
    const verdicts = new Map([[ACME, { url: ACME, verified: true }], ["https://acme.example", { url: "https://acme.example", verified: true }]]);
    const profile = profileFromAnswer(answer({ recentNews: [{ summary: "Opened an office.", date: "last Tuesday", sourceUrls: [ACME] }] }), verdicts);
    expect(profile.website).toBe("https://acme.example/");
    expect(profile.recentNews[0]!.date).toBe("");
  });

  it("drops an empty claim even with a source, and a news item without one", () => {
    const verdicts = new Map([[ACME, { url: ACME, verified: true }]]);
    const profile = profileFromAnswer(answer({ overview: { value: "  ", sourceUrls: [ACME] }, products: { value: [], sourceUrls: [ACME] }, recentNews: [{ summary: "Rumour", date: "", sourceUrls: [] }] }), verdicts);
    expect(profile.overview).toBeNull();
    expect(profile.products).toBeNull();
    expect(profile.recentNews).toEqual([]);
  });
});

describe("researching a company", () => {
  it("asks the model with web access, then checks what it cited", async () => {
    const run = vi.fn(async () => answer());
    const profile = await researchCompany({ name: "Acme", title: "Designer", place: "Lahore", urls: ["https://www.linkedin.com/jobs/1", "https://careers.acme.example/jobs/7"] }, { llm: { backend: "claude-cli", canSearchWeb: true, run } as never, fetcher: page("About Acme") });
    expect(run).toHaveBeenCalledOnce();
    const request = (run.mock.calls[0] as unknown as [{ web: boolean; prompt: string }])[0];
    expect(request.web).toBe(true);
    // The employer's own page is given as a starting point, not the job board's.
    expect(request.prompt).toContain("https://careers.acme.example");
    expect(request.prompt).not.toContain("linkedin");
    expect(profile.overview?.sources[0]?.verified).toBe(true);
  });
});

describe("when a profile is due", () => {
  const now = new Date("2026-12-01T00:00:00Z");
  const day = 86_400_000;
  it("is missing, failed more than a day ago, or older than 30 days", () => {
    expect(needsResearch(null, now)).toBe(true);
    expect(needsResearch({ status: "done", researchedAt: new Date(now.getTime() - 29 * day), updatedAt: now }, now)).toBe(false);
    expect(needsResearch({ status: "done", researchedAt: new Date(now.getTime() - 31 * day), updatedAt: now }, now)).toBe(true);
    expect(needsResearch({ status: "failed", researchedAt: null, updatedAt: new Date(now.getTime() - 3_600_000) }, now)).toBe(false);
    expect(needsResearch({ status: "failed", researchedAt: null, updatedAt: new Date(now.getTime() - 2 * day) }, now)).toBe(true);
  });
});

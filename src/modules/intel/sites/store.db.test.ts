import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { SiteRecipe } from "./recipe";
import { createTestClient, resetDatabase } from "@/test/db";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
const fetching = vi.hoisted(() => ({ jobs: [] as { title: string; url: string }[] }));
vi.mock("./fetchers", async (original) => ({
  ...(await original<typeof import("./fetchers")>()),
  httpFetcher: async (url: string) => ({
    ok: true,
    page: {
      url,
      html: `<ul>${fetching.jobs.map((job) => `<li class="o"><a href="${job.url}">${job.title}</a></li>`).join("")}</ul>`,
      text: "",
    },
  }),
}));

const { addSite, listSites, MAX_SITES, recordFetch, saveLearned } = await import("./store");
const { loadSiteSources } = await import("./source");
const { intelConfigSchema } = await import("../config");

const prisma = () => db.client!;
const recipe: SiteRecipe = {
  version: 1,
  strategy: "html-list",
  listUrls: ["https://careers.acme.example/jobs"],
  pagination: null,
  item: { selector: "li.o", title: "a", link: "a", company: "", location: "", description: "" },
  linkPattern: "",
  detailSelector: "",
  defaults: { company: "Acme", location: "Lahore", remote: null },
  fetchWith: "http",
};

beforeEach(async () => {
  await resetDatabase(prisma());
  fetching.jobs = [];
});
afterAll(() => prisma().$disconnect());

describe("adding a site", () => {
  it("keeps it once, waiting to be learned, and refuses blocked sites and a full list", async () => {
    const first = await addSite("careers.acme.example/jobs");
    expect(first.ok).toBe(true);
    expect(await addSite("https://careers.acme.example/jobs")).toEqual({ ok: false, reason: "That site is already added." });
    expect(await addSite("https://www.linkedin.com/jobs")).toMatchObject({ ok: false });
    expect((await listSites())[0]).toMatchObject({ host: "careers.acme.example", status: "learning", strategy: null });
    for (let n = 0; n < MAX_SITES; n++) await prisma().intelSite.upsert({ where: { url: `https://s${n}.example/` }, create: { url: `https://s${n}.example/`, host: `s${n}.example` }, update: {} });
    expect(await addSite("https://one-too-many.example/")).toMatchObject({ ok: false });
  });
});

describe("a site's health", () => {
  it("breaks after two fetches in a row that find nothing, and heals when one finds jobs", async () => {
    const site = await prisma().intelSite.create({ data: { url: "https://a.example/", host: "a.example" } });
    await saveLearned(site.id, { recipe, name: "Acme", notes: "" });
    expect(await recordFetch(site.id, { jobs: 0, error: "none" })).toBe("ready");
    expect(await recordFetch(site.id, { jobs: 0, error: "none" })).toBe("broken");
    expect((await prisma().intelSite.findUniqueOrThrow({ where: { id: site.id } })).status).toBe("broken");
    await prisma().intelSite.update({ where: { id: site.id }, data: { status: "ready" } });
    expect(await recordFetch(site.id, { jobs: 3, error: null })).toBe("ready");
    expect((await prisma().intelSite.findUniqueOrThrow({ where: { id: site.id } })).failures).toBe(0);
  });
});

describe("the added sites as a source", () => {
  it("reads each ready site by its recipe into listings named for it, and skips the others", async () => {
    const ready = await prisma().intelSite.create({ data: { url: "https://a.example/", host: "a.example" } });
    await saveLearned(ready.id, { recipe, name: "Acme", notes: "" });
    await prisma().intelSite.create({ data: { url: "https://b.example/", host: "b.example", status: "learning" } });
    await prisma().intelSite.create({ data: { url: "https://c.example/", host: "c.example", status: "ready", enabled: false, recipe } });
    fetching.jobs = [{ title: "Role A", url: "/jobs/1" }, { title: "Role B", url: "/jobs/2" }];
    const { jobs, outcomes } = await loadSiteSources(intelConfigSchema.parse({ enabled: true }));
    expect(outcomes).toEqual([{ source: `site:${ready.id}`, label: "Acme", status: "done", fetched: 2, error: null }]);
    expect(jobs.map((job) => [job.title, job.company, job.place, job.via, job.source])).toEqual([
      ["Role A", "Acme", "Lahore", "Acme", `site:${ready.id}`],
      ["Role B", "Acme", "Lahore", "Acme", `site:${ready.id}`],
    ]);
    expect(await prisma().intelSourceBudget.count({ where: { source: `site:${ready.id}` } })).toBe(1);
  });

  it("marks a site that finds nothing, without failing the others, and honours the request limit", async () => {
    const one = await prisma().intelSite.create({ data: { url: "https://a.example/", host: "a.example" } });
    await saveLearned(one.id, { recipe, name: "Acme", notes: "" });
    const config = intelConfigSchema.parse({ enabled: true, limits: { sourceRequestsPerDay: 1 } });
    const first = await loadSiteSources(config);
    expect(first.outcomes[0]).toMatchObject({ status: "failed", fetched: 0 });
    const second = await loadSiteSources(config);
    expect(second.outcomes[0]).toMatchObject({ status: "skipped" });
    expect((await prisma().intelSite.findUniqueOrThrow({ where: { id: one.id } })).failures).toBe(1);
  });
});

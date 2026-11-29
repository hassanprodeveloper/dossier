import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { FoundPosting } from "@/lib/job-search/search";
import { createTestClient, resetDatabase } from "@/test/db";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});

// Two portals are on in Settings → Job search; what each answers is set per test.
const portals = vi.hoisted(() => ({ answers: {} as Record<string, FoundPosting[] | "fail">, full: false }));
vi.mock("@/lib/job-search/config", async (original) => ({
  ...(await original<typeof import("@/lib/job-search/config")>()),
  loadJobSearchConfig: async () => ({ portals: [{ id: "JSEARCH", on: true }, { id: "FREEHIRE", on: true }] }),
}));
vi.mock("@/lib/job-search/find", () => ({
  // The portals answer from `portals.answers`; the module only reads, so nothing of Dossier's library is touched.
  askSource: async (_query: unknown, { source }: { source: string }) => {
    const answer = portals.answers[source] ?? [];
    return answer === "fail" ? { ok: false, problem: "unavailable", message: "It didn't answer." } : { ok: true, source, postings: answer, next: null };
  },
  fullText: async (posting: { description: string }) => (portals.full ? `${posting.description} The whole text.` : null),
}));

const { ingest, createRun, pruneOld, pruneOrphans } = await import("./run");
const { intelConfigSchema } = await import("../config");

const prisma = () => db.client!;
const text = (n: number) => Array.from({ length: 60 }, (_, i) => `w${n}x${i}`).join(" ");
const posting = (source: string, id: string, over: Partial<FoundPosting> = {}): FoundPosting => ({
  source,
  externalId: id,
  title: "Senior Designer",
  company: "Acme",
  place: "Lahore",
  remote: false,
  salary: "",
  postedAt: null,
  url: `https://example.com/${source}/${id}`,
  via: source,
  description: text(1),
  complete: true,
  ...over,
});
const config = (over: object = {}) => intelConfigSchema.parse({ enabled: true, searches: [{ keywords: "designer", country: "pk" }], ...over });
const NOW = new Date("2026-12-01T09:00:00Z");

beforeEach(async () => {
  await resetDatabase(prisma());
  portals.answers = {};
  portals.full = false;
});
afterAll(() => prisma().$disconnect());

describe("a fetch", () => {
  it("puts each listing in the pool once, one job for the same posting on two portals, and logs each source", async () => {
    portals.answers = { JSEARCH: [posting("JSEARCH", "1"), posting("JSEARCH", "2", { title: "Illustrator" })], FREEHIRE: [posting("FREEHIRE", "9")] };
    const runId = await createRun("manual", NOW);
    const result = await ingest(runId, { config: config(), now: NOW });
    expect(await prisma().intelJob.count()).toBe(2);
    expect(result.created).toHaveLength(2);
    expect(await prisma().intelJobPosting.count()).toBe(3);
    const sources = await prisma().intelRunSource.findMany({ where: { runId }, orderBy: { source: "asc" } });
    expect(sources.map((s) => [s.source, s.status, s.fetched])).toEqual([["FREEHIRE", "done", 1], ["JSEARCH", "done", 2]]);
    expect(sources.reduce((sum, s) => sum + s.created, 0)).toBe(2);
    expect(sources.reduce((sum, s) => sum + s.duplicate, 0)).toBe(1);
  });

  it("writes nothing in Dossier's library or searches", async () => {
    portals.answers = { JSEARCH: [posting("JSEARCH", "1")], FREEHIRE: [] };
    await ingest(await createRun("manual", NOW), { config: config(), now: NOW });
    expect(await prisma().posting.count()).toBe(0);
    expect(await prisma().postingSearch.count()).toBe(0);
    expect(await prisma().postingFind.count()).toBe(0);
  });

  it("counts a whole-text fetch as a request to the portal, and stops asking when its limit is used up", async () => {
    portals.full = true;
    portals.answers = { JSEARCH: [{ ...posting("JSEARCH", "1"), complete: false, description: "snippet" }, { ...posting("JSEARCH", "2", { title: "Illustrator" }), complete: false, description: "other snippet" }], FREEHIRE: [] };
    await ingest(await createRun("manual", NOW), { config: config({ limits: { sourceRequestsPerDay: 2 } }), now: NOW });
    // One for the search, one for the first whole text; the limit of two is then used up.
    expect(await prisma().intelSourceBudget.count({ where: { source: "JSEARCH" } })).toBe(2);
    const texts = (await prisma().intelJobPosting.findMany({ select: { description: true } })).map((entry) => entry.description).toSorted();
    expect(texts).toEqual(["other snippet", "snippet The whole text."]);
  });

  it("is idempotent: the same fetch again creates nothing and updates nothing", async () => {
    portals.answers = { JSEARCH: [posting("JSEARCH", "1")], FREEHIRE: [] };
    await ingest(await createRun("manual", NOW), { config: config(), now: NOW });
    const again = await ingest(await createRun("manual", NOW), { config: config({ limits: { sourceRequestsPerDay: 50 } }), now: new Date(NOW.getTime() + 3_600_000) });
    expect(again).toMatchObject({ created: [], updated: [], closed: [] });
    expect(await prisma().intelJob.count()).toBe(1);
    expect(await prisma().intelJobPosting.count()).toBe(1);
  });

  it("isolates a failing source: the other still lands, and the failure is logged", async () => {
    portals.answers = { JSEARCH: "fail", FREEHIRE: [posting("FREEHIRE", "9")] };
    const runId = await createRun("manual", NOW);
    await ingest(runId, { config: config(), now: NOW });
    expect(await prisma().intelJob.count()).toBe(1);
    const failed = await prisma().intelRunSource.findFirstOrThrow({ where: { runId, source: "JSEARCH" } });
    expect(failed).toMatchObject({ status: "failed", error: "It didn't answer.", fetched: 0 });
  });

  it("keeps a source to its own request limit per rolling 24 hours", async () => {
    portals.answers = { JSEARCH: [posting("JSEARCH", "1")], FREEHIRE: [] };
    const limited = config({ limits: { sourceRequestsPerDay: 1 } });
    await ingest(await createRun("manual", NOW), { config: limited, now: NOW });
    const runId = await createRun("manual", NOW);
    await ingest(runId, { config: limited, now: new Date(NOW.getTime() + 3_600_000) });
    expect(await prisma().intelSourceBudget.count({ where: { source: "JSEARCH" } })).toBe(1);
    const skipped = await prisma().intelRunSource.findFirstOrThrow({ where: { runId, source: "JSEARCH" } });
    expect(skipped.status).toBe("skipped");
    // A day later it may ask again.
    const next = await createRun("manual", NOW);
    await ingest(next, { config: limited, now: new Date(NOW.getTime() + 25 * 3_600_000) });
    expect((await prisma().intelRunSource.findFirstOrThrow({ where: { runId: next, source: "JSEARCH" } })).status).toBe("done");
    expect(await prisma().intelSourceBudget.count({ where: { source: "JSEARCH" } })).toBe(2);
  });

  it("closes a job the sources stopped listing and says so", async () => {
    portals.answers = { JSEARCH: [posting("JSEARCH", "1")], FREEHIRE: [] };
    await ingest(await createRun("manual", NOW), { config: config(), now: NOW });
    portals.answers = { JSEARCH: [], FREEHIRE: [] };
    const later = new Date(NOW.getTime() + 31 * 86_400_000);
    const result = await ingest(await createRun("manual", later), { config: config(), now: later });
    expect(result.closed).toHaveLength(1);
    expect((await prisma().intelJob.findFirstOrThrow()).status).toBe("closed");
  });

  it("times its stages on the run", async () => {
    portals.answers = { JSEARCH: [posting("JSEARCH", "1")], FREEHIRE: [] };
    const runId = await createRun("manual", NOW);
    await ingest(runId, { config: config(), now: NOW });
    const run = await prisma().intelRun.findUniqueOrThrow({ where: { id: runId } });
    expect(Object.keys(run.timings as object).toSorted()).toEqual(["group", "ingest"]);
  });
});

describe("rows of a deleted profile", () => {
  it("are removed, and a profile that still exists keeps its matches", async () => {
    portals.answers = { JSEARCH: [posting("JSEARCH", "1")], FREEHIRE: [] };
    const result = await ingest(await createRun("manual", NOW), { config: config(), now: NOW });
    const jobId = result.created[0]!;
    await prisma().intelMatch.create({ data: { jobId, profileId: "first", score: 80, matched: [], gaps: [] } });
    await prisma().intelMatch.create({ data: { jobId, profileId: "deleted-profile", score: 80, matched: [], gaps: [] } });
    await prisma().intelLearningPath.create({ data: { profileId: "deleted-profile", steps: [], basedOn: [] } });
    expect(await pruneOrphans()).toBe(2);
    expect((await prisma().intelMatch.findMany()).map((match) => match.profileId)).toEqual(["first"]);
  });
});

describe("old logs", () => {
  it("go after their time: runs and calls after 90 days", async () => {
    const day = 86_400_000;
    const old = new Date(NOW.getTime() - 100 * day);
    const oldRun = await prisma().intelRun.create({ data: { trigger: "manual", timings: {}, startedAt: old } });
    await prisma().intelRunSource.create({ data: { runId: oldRun.id, source: "JSEARCH", label: "JSearch", status: "done" } });
    await prisma().intelRun.create({ data: { trigger: "manual", timings: {}, startedAt: new Date(NOW.getTime() - 10 * day) } });
    await prisma().intelLlmCall.create({ data: { task: "smoke-test", backend: "dossier", durationMs: 1, ok: true, createdAt: old } });
    expect(await pruneOld(NOW)).toBe(2);
    expect(await prisma().intelRun.count()).toBe(1);
    expect(await prisma().intelRunSource.count()).toBe(0);
    expect(await prisma().intelLlmCall.count()).toBe(0);
  });
});

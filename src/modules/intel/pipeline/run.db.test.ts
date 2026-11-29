import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { FoundPosting } from "@/lib/job-search/search";
import { createTestClient, resetDatabase } from "@/test/db";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
const portals = vi.hoisted(() => ({ found: [] as FoundPosting[] }));
vi.mock("@/lib/job-search/config", async (original) => ({
  ...(await original<typeof import("@/lib/job-search/config")>()),
  loadJobSearchConfig: async () => ({ portals: [{ id: "JSEARCH", on: true }] }),
}));
vi.mock("@/lib/job-search/find", () => ({
  askSource: async (_query: unknown, { source }: { source: string }) => ({ ok: true, source, postings: portals.found, next: null }),
  fullText: async () => null,
}));
const scoring = vi.hoisted(() => ({ score: vi.fn() }));
// What scoring reads of the profile includes its skills, so a change to them changes it.
vi.mock("@/lib/scoring", () => ({ loadPostingScorer: async () => scoring.score, loadScoringProfile: async () => ({ data: { skills: (await db.client!.skill.findMany()).map((skill) => skill.name) }, levels: {}, workplace: {} }) }));

const { executePipeline, runNow } = await import("./run");
const { on, clearHandlers } = await import("./events");
const { resetStages } = await import("./stages");
const { saveIntelConfig } = await import("../settings");

const prisma = () => db.client!;
const text = Array.from({ length: 60 }, (_, i) => `w${i}`).join(" ");
const posting = (id: string): FoundPosting => ({ source: "JSEARCH", externalId: id, title: `Designer ${id}`, company: `Co ${id}`, place: "Lahore", remote: false, salary: "", postedAt: null, url: `https://e.example/${id}`, via: "x", description: text, complete: true });
const fit = (score: number) => ({ data: { score, reasons: [], redFlags: [], breakdown: { factors: [], cap: null, requirements: [{ text: "React", mustHave: true, covered: false, evidence: null, skill: "React" }] } }, scoredWith: "score-posting@3" });

beforeEach(async () => {
  await resetDatabase(prisma());
  clearHandlers();
  resetStages();
  scoring.score.mockReset();
  await saveIntelConfig({ enabled: true, threshold: 70, searches: [{ keywords: "designer", place: "", country: "pk", remoteOnly: false }] });
});
afterAll(() => prisma().$disconnect());

describe("a whole run", () => {
  it("fetches, groups, then reacts to what changed: job.created → match → match.changed, in order", async () => {
    portals.found = [posting("1"), posting("2")];
    scoring.score.mockResolvedValue(fit(88));
    const seen: string[] = [];
    on("*", (event) => void seen.push(event.type));
    const runId = await runNow("manual");
    expect(seen).toEqual(["run.started", "job.created", "match.changed", "companies.due", "pool.settled", "aggregates.changed", "run.finished"]);
    const run = await prisma().intelRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run.status).toBe("done");
    expect(Object.keys(run.timings as object).toSorted()).toEqual(["aggregate", "group", "ingest", "match", "path", "research"]);
    expect(await prisma().intelMatch.count({ where: { listedAt: { not: null } } })).toBe(2);
  });

  it("recomputes only what changed: a second identical run scores nothing and announces nothing new", async () => {
    portals.found = [posting("1")];
    scoring.score.mockResolvedValue(fit(88));
    await runNow("manual");
    const seen: string[] = [];
    on("*", (event) => void seen.push(event.type));
    await saveIntelConfig({ limits: { sourceRequestsPerDay: 50, maxLlmCallsPerRun: 60, maxTokensPerRun: 400_000, maxResearchPerRun: 5, maxScoresPerRun: 40 } });
    await runNow("manual");
    expect(scoring.score).toHaveBeenCalledOnce();
    expect(seen).toEqual(["run.started", "companies.due", "pool.settled", "aggregates.changed", "run.finished"]);
  });

  it("keeps to the run's allowance of scores across the whole run", async () => {
    portals.found = [posting("1"), posting("2"), posting("3")];
    scoring.score.mockResolvedValue(fit(88));
    await saveIntelConfig({ limits: { sourceRequestsPerDay: 50, maxLlmCallsPerRun: 60, maxTokensPerRun: 400_000, maxResearchPerRun: 5, maxScoresPerRun: 2 } });
    await runNow("manual");
    expect(scoring.score).toHaveBeenCalledTimes(2);
  });

  it("ends the run as failed, and announces it, when the fetch itself blows up", async () => {
    portals.found = [posting("1")];
    await prisma().intelRun.deleteMany();
    const failing = await prisma().intelRun.create({ data: { trigger: "manual", timings: {} } });
    const seen: string[] = [];
    on("*", (event) => void seen.push(event.type));
    // An aborted signal stops it at the first await.
    const controller = new AbortController();
    controller.abort();
    await expect(executePipeline(failing.id, { signal: controller.signal })).rejects.toBeTruthy();
    expect((await prisma().intelRun.findUniqueOrThrow({ where: { id: failing.id } })).status).toBe("cancelled");
    expect(seen.at(-1)).toBe("run.finished");
  });

  it("scores what an earlier run left unscored, a few at a time, until all are", async () => {
    portals.found = [posting("1"), posting("2"), posting("3")];
    scoring.score.mockResolvedValue(fit(88));
    await saveIntelConfig({ limits: { sourceRequestsPerDay: 50, maxLlmCallsPerRun: 60, maxTokensPerRun: 400_000, maxResearchPerRun: 5, maxScoresPerRun: 2 } });
    await runNow("manual");
    expect(await prisma().intelMatch.count()).toBe(2);
    await runNow("manual");
    expect(await prisma().intelMatch.count()).toBe(3);
    expect(scoring.score).toHaveBeenCalledTimes(3);
    await runNow("manual");
    expect(scoring.score).toHaveBeenCalledTimes(3);
  });

  it("applies a changed threshold to jobs already scored, without scoring them again", async () => {
    portals.found = [posting("1")];
    scoring.score.mockResolvedValue(fit(75));
    await runNow("manual");
    expect(await prisma().intelMatch.count({ where: { listedAt: { not: null } } })).toBe(1);
    await saveIntelConfig({ threshold: 90, limits: { sourceRequestsPerDay: 50, maxLlmCallsPerRun: 60, maxTokensPerRun: 400_000, maxResearchPerRun: 5, maxScoresPerRun: 40 } });
    await runNow("manual");
    expect(await prisma().intelMatch.count({ where: { listedAt: { not: null } } })).toBe(0);
    expect(scoring.score).toHaveBeenCalledOnce();
  });

  it("matches a job again when the filters now let it through", async () => {
    portals.found = [{ ...posting("1"), place: "Karachi" }];
    scoring.score.mockResolvedValue(fit(88));
    await runNow("manual");
    expect(await prisma().intelMatch.findFirstOrThrow()).toMatchObject({ filteredOut: expect.any(String), listedAt: null });
    await saveIntelConfig({ filters: { remote: true, onsitePlaces: ["Lahore", "Karachi"], employmentTypes: ["full-time", "part-time"], allowUnknownEmployment: true }, limits: { sourceRequestsPerDay: 50, maxLlmCallsPerRun: 60, maxTokensPerRun: 400_000, maxResearchPerRun: 5, maxScoresPerRun: 40 } });
    await runNow("manual");
    expect(await prisma().intelMatch.findFirstOrThrow()).toMatchObject({ filteredOut: null, score: 88 });
  });

  it("scores again when the profile's skills change", async () => {
    portals.found = [posting("1")];
    scoring.score.mockResolvedValue(fit(88));
    await runNow("manual");
    await saveIntelConfig({ limits: { sourceRequestsPerDay: 50, maxLlmCallsPerRun: 60, maxTokensPerRun: 400_000, maxResearchPerRun: 5, maxScoresPerRun: 40 } });
    await runNow("manual");
    expect(scoring.score).toHaveBeenCalledOnce();
    await prisma().skill.create({ data: { profileId: "first", name: "Rust" } });
    await runNow("manual");
    expect(scoring.score).toHaveBeenCalledTimes(2);
  });

  it("ends a run as failed when every source failed or there was nothing to fetch", async () => {
    portals.found = [];
    await saveIntelConfig({ searches: [] });
    const none = await runNow("manual");
    expect(await prisma().intelRun.findUniqueOrThrow({ where: { id: none } })).toMatchObject({ status: "failed", error: expect.stringContaining("Nothing to fetch") });
  });

  it("stops the stages, and ends cancelled, when the run is cancelled between them", async () => {
    portals.found = [posting("1")];
    scoring.score.mockResolvedValue(fit(88));
    const controller = new AbortController();
    on("job.created", () => controller.abort());
    const failing = await prisma().intelRun.create({ data: { trigger: "manual", timings: {} } });
    await expect(executePipeline(failing.id, { signal: controller.signal })).rejects.toBeTruthy();
    expect((await prisma().intelRun.findUniqueOrThrow({ where: { id: failing.id } })).status).toBe("cancelled");
  });

  it("looks for companies to research only among the active profile's matches", async () => {
    portals.found = [posting("1")];
    scoring.score.mockResolvedValue(fit(88));
    await prisma().profile.create({ data: { id: "second", name: "Second", levelFrom: "mid", levelTo: "senior" } });
    // A job the filters keep out for the active profile (on-site in Karachi), which the other profile has a listed match for.
    const { placeJob } = await import("../pool/group");
    const other = (await placeJob({ source: "JSEARCH", externalId: "other", url: "https://e.example/other", via: "x", title: "Accountant", company: "Globex", place: "Karachi", remote: false, salary: "", postedAt: null, description: text }, { now: new Date() })).jobId;
    await prisma().intelMatch.create({ data: { jobId: other, profileId: "second", score: 90, matched: [], gaps: [], scoredHash: "x", listedAt: new Date() } });
    const due: string[][] = [];
    on("companies.due", (event) => void due.push(event.jobIds));
    await runNow("manual");
    expect(due.flat()).not.toContain(other);
    expect(due.flat()).toHaveLength(1);
  });
});

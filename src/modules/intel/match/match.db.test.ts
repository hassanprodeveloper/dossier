import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
const scoring = vi.hoisted(() => ({ score: vi.fn() }));
vi.mock("@/lib/scoring", () => ({ loadPostingScorer: async () => scoring.score, loadScoringProfile: async () => ({ data: {}, levels: {}, workplace: {} }) }));

const { matchJobs } = await import("./match");
const { intelConfigSchema } = await import("../config");
const { placeJob } = await import("../pool/group");

const prisma = () => db.client!;
const text = Array.from({ length: 60 }, (_, i) => `w${i}`).join(" ");
const raw = (id: string, over: object = {}) => ({ source: "JSEARCH", externalId: id, url: `https://e.example/${id}`, via: "x", title: `Designer ${id}`, company: `Co ${id}`, place: "Lahore", remote: false, salary: "", postedAt: null, description: text, ...over });
const fit = (score: number) => ({
  data: {
    score,
    reasons: [],
    redFlags: [],
    breakdown: { factors: [], cap: null, requirements: [{ text: "React", mustHave: true, covered: true, evidence: "x", skill: "React" }, { text: "Rust", mustHave: true, covered: false, evidence: null, skill: "Rust" }] },
  },
  scoredWith: "score-posting@3",
});
const config = (over: object = {}) => intelConfigSchema.parse({ enabled: true, threshold: 70, ...over });
const NOW = new Date("2026-12-01T09:00:00Z");

beforeEach(async () => {
  await resetDatabase(prisma());
  scoring.score.mockReset();
});
afterAll(() => prisma().$disconnect());

describe("matching jobs against a profile", () => {
  it("scores a job, keeps its matched skills and gaps, and lists it at or above the threshold", async () => {
    scoring.score.mockResolvedValue(fit(82));
    const { jobId } = await placeJob(raw("1"), { now: NOW });
    const summary = await matchJobs([jobId], { config: config(), now: NOW });
    expect(summary).toMatchObject({ profileId: TEST_PROFILE_ID, scored: 1, listed: 1, changed: [jobId], problem: null });
    const match = await prisma().intelMatch.findFirstOrThrow({ where: { jobId } });
    expect(match).toMatchObject({ score: 82, matched: ["React"], gaps: [{ name: "Rust", severity: "must" }], scoredWith: "score-posting@3", filteredOut: null });
    expect(match.listedAt).toEqual(NOW);
  });

  it("doesn't list a job below the threshold", async () => {
    scoring.score.mockResolvedValue(fit(69));
    const { jobId } = await placeJob(raw("1"), { now: NOW });
    await matchJobs([jobId], { config: config(), now: NOW });
    expect((await prisma().intelMatch.findFirstOrThrow({ where: { jobId } })).listedAt).toBeNull();
  });

  it("filters before scoring, so a job ruled out costs no score", async () => {
    const { jobId } = await placeJob(raw("1", { place: "Karachi" }), { now: NOW });
    const summary = await matchJobs([jobId], { config: config(), now: NOW });
    expect(summary).toMatchObject({ filtered: 1, scored: 0 });
    expect(scoring.score).not.toHaveBeenCalled();
    expect(await prisma().intelMatch.findFirstOrThrow({ where: { jobId } })).toMatchObject({ score: 0, filteredOut: expect.stringContaining("outside Lahore"), listedAt: null });
  });

  it("skips a job that hasn't changed since it was scored, and scores it again when it has", async () => {
    scoring.score.mockResolvedValue(fit(80));
    const { jobId } = await placeJob(raw("1"), { now: NOW });
    await matchJobs([jobId], { config: config(), now: NOW });
    expect(await matchJobs([jobId], { config: config(), now: NOW })).toMatchObject({ unchanged: 1, scored: 0, changed: [] });
    expect(scoring.score).toHaveBeenCalledOnce();
    await placeJob(raw("1", { description: `${text} and a new paragraph about the role` }), { now: NOW });
    expect(await matchJobs([jobId], { config: config(), now: NOW })).toMatchObject({ scored: 1 });
    expect(scoring.score).toHaveBeenCalledTimes(2);
  });

  it("lists or unlists a scored job when only the threshold changed, without scoring again", async () => {
    scoring.score.mockResolvedValue(fit(75));
    const { jobId } = await placeJob(raw("1"), { now: NOW });
    await matchJobs([jobId], { config: config({ threshold: 90 }), now: NOW });
    expect((await prisma().intelMatch.findFirstOrThrow({ where: { jobId } })).listedAt).toBeNull();
    await matchJobs([jobId], { config: config({ threshold: 70 }), now: NOW });
    expect((await prisma().intelMatch.findFirstOrThrow({ where: { jobId } })).listedAt).toEqual(NOW);
    expect(scoring.score).toHaveBeenCalledOnce();
  });

  it("stops at the run's allowance of attempts, and carries on past a job that fails to score", async () => {
    scoring.score.mockRejectedValueOnce(new Error("model hiccup")).mockResolvedValue(fit(90));
    const ids = [];
    for (const id of ["1", "2", "3"]) ids.push((await placeJob(raw(id), { now: NOW })).jobId);
    const summary = await matchJobs(ids, { config: config({ limits: { maxScoresPerRun: 2 } }), now: NOW });
    // The first failed and the second worked: two attempts, the allowance; the third waits for the next run.
    expect(summary).toMatchObject({ scored: 1, failed: 1 });
    expect(scoring.score).toHaveBeenCalledTimes(2);
    expect(await prisma().intelMatch.count()).toBe(2);
  });

  it("says why when the profile's levels aren't chosen, and scores nothing", async () => {
    await prisma().profile.update({ where: { id: TEST_PROFILE_ID }, data: { levelFrom: null, levelTo: null } });
    const { jobId } = await placeJob(raw("1"), { now: NOW });
    const summary = await matchJobs([jobId], { config: config(), now: NOW });
    expect(summary.problem).toMatch(/levels/);
    expect(scoring.score).not.toHaveBeenCalled();
  });

  it("leaves closed jobs alone", async () => {
    const { jobId } = await placeJob(raw("1"), { now: NOW });
    await prisma().intelJob.update({ where: { id: jobId }, data: { status: "closed" } });
    expect(await matchJobs([jobId], { config: config(), now: NOW })).toMatchObject({ scored: 0, filtered: 0, changed: [] });
  });

  it("counts a failed attempt against the run's allowance, so a model that errors on everything isn't asked for every job", async () => {
    scoring.score.mockRejectedValue(new Error("model down"));
    const ids = [];
    for (const id of ["1", "2", "3", "4"]) ids.push((await placeJob(raw(id), { now: NOW })).jobId);
    const summary = await matchJobs(ids, { config: config({ limits: { maxScoresPerRun: 2 } }), now: NOW });
    expect(scoring.score).toHaveBeenCalledTimes(2);
    expect(summary).toMatchObject({ scored: 0, failed: 2 });
  });

  it("stops after three failures in a row, whatever the allowance", async () => {
    scoring.score.mockRejectedValue(new Error("model down"));
    const ids = [];
    for (const id of ["1", "2", "3", "4", "5", "6"]) ids.push((await placeJob(raw(id), { now: NOW })).jobId);
    const summary = await matchJobs(ids, { config: config(), now: NOW });
    expect(scoring.score).toHaveBeenCalledTimes(3);
    expect(summary.problem).toMatch(/three times in a row/);
  });

  it("lets a job that failed rest, longer each time, and tries it at once when its text changes", async () => {
    const { jobId } = await placeJob(raw("1"), { now: NOW });
    scoring.score.mockRejectedValue(new Error("odd output"));
    await matchJobs([jobId], { config: config(), now: NOW });
    expect(await prisma().intelMatch.findFirstOrThrow()).toMatchObject({ failures: 1, score: 0, listedAt: null });
    // Within the half hour: not asked.
    await matchJobs([jobId], { config: config(), now: new Date(NOW.getTime() + 10 * 60_000) });
    expect(scoring.score).toHaveBeenCalledOnce();
    // After it: asked again, and it fails again, so it waits twice as long.
    const later = new Date(NOW.getTime() + 31 * 60_000);
    await matchJobs([jobId], { config: config(), now: later });
    expect(scoring.score).toHaveBeenCalledTimes(2);
    expect((await prisma().intelMatch.findFirstOrThrow()).failures).toBe(2);
    await matchJobs([jobId], { config: config(), now: new Date(later.getTime() + 45 * 60_000) });
    expect(scoring.score).toHaveBeenCalledTimes(2);
    // New text: a fresh chance, and success clears the failures.
    await placeJob(raw("1", { description: `${text} with a new paragraph` }), { now: NOW });
    scoring.score.mockResolvedValue(fit(80));
    await matchJobs([jobId], { config: config(), now: new Date(later.getTime() + 46 * 60_000) });
    expect(await prisma().intelMatch.findFirstOrThrow()).toMatchObject({ failures: 0, score: 80, failedHash: "" });
  });

  it("keeps a job's earlier score and listing when scoring it again fails", async () => {
    scoring.score.mockResolvedValue(fit(90));
    const { jobId } = await placeJob(raw("1"), { now: NOW });
    await matchJobs([jobId], { config: config(), now: NOW });
    await placeJob(raw("1", { description: `${text} changed` }), { now: NOW });
    scoring.score.mockRejectedValue(new Error("down"));
    await matchJobs([jobId], { config: config(), now: NOW });
    expect(await prisma().intelMatch.findFirstOrThrow()).toMatchObject({ score: 90, failures: 1 });
    expect((await prisma().intelMatch.findFirstOrThrow()).listedAt).not.toBeNull();
  });
});

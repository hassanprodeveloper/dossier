import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});

const { basisChanged, basisOf, generatePath } = await import("./generate");
const { pathStepsSchema } = await import("./schema");
const { placeJob } = await import("../pool/group");

const prisma = () => db.client!;
const NOW = new Date("2026-12-02T12:00:00Z");
const pad = Array.from({ length: 50 }, (_, i) => `filler${i}`).join(" ");
type Gap = { name: string; severity: "must" | "nice" };

async function job(id: string, gaps: Gap[], score = 90) {
  const { jobId } = await placeJob({ source: "JSEARCH", externalId: id, url: `https://e.example/${id}`, via: "x", title: `Role ${id}`, company: `Co ${id}`, place: "Lahore", remote: false, salary: "", postedAt: null, description: pad }, { now: NOW });
  await prisma().intelMatch.create({ data: { jobId, profileId: TEST_PROFILE_ID, score, matched: [], gaps, listedAt: NOW } });
  return jobId;
}
const must = (name: string): Gap => ({ name, severity: "must" });
const llmOf = (steps: object[]) => {
  const run = vi.fn(async () => ({ summary: "Start with Kubernetes.", steps }));
  return { llm: { backend: "dossier", canSearchWeb: false, run } as never, run };
};
const ok = async (url: string) => ({ ok: true as const, page: { url, html: null, text: "" } });
const down = async () => ({ ok: false as const, error: "gone" });

beforeEach(() => resetDatabase(prisma()));
afterAll(() => prisma().$disconnect());

describe("the learning path", () => {
  it("is ordered by the model but counted from the data: what a step unlocks, never what the model says", async () => {
    await job("1", [must("Kubernetes"), must("Terraform")]);
    await job("2", [must("Kubernetes")]);
    const { llm } = llmOf([
      { skill: "Terraform", why: "Builds on Kubernetes.", effort: "about 2 weeks", resources: [] },
      { skill: "Kubernetes", why: "It unlocks 99 jobs!", effort: "about 3 weeks", resources: [{ title: "Docs", url: "https://kubernetes.io/docs/" }, { title: "Made up", url: "https://nope.example/course" }] },
      { skill: "COBOL", why: "Not a gap.", effort: "", resources: [] },
    ]);
    const result = await generatePath(TEST_PROFILE_ID, { now: NOW, llm, fetcher: async (url) => (url.includes("kubernetes.io") ? ok(url) : down()) });
    expect(result).toMatchObject({ generated: true, reason: "generated" });
    const stored = await prisma().intelLearningPath.findFirstOrThrow();
    const steps = pathStepsSchema.parse(stored.steps);
    // The model's order, its unknown skill dropped.
    expect(steps.map((step) => step.skill)).toEqual(["Terraform", "Kubernetes"]);
    // Counted from the pool, whatever the model said.
    expect(steps[1]!.unlocks).toMatchObject({ count: 2, mustCount: 2 });
    expect(steps[1]!.unlocks.jobs.map((entry) => entry.title).toSorted()).toEqual(["Role 1", "Role 2"]);
    expect(steps[0]!.unlocks.count).toBe(1);
    // Only the address that could be read is kept.
    expect(steps[1]!.resources).toEqual([{ title: "Docs", url: "https://kubernetes.io/docs/" }]);
    expect(stored.summary).toBe("Start with Kubernetes.");
  });

  it("puts a top gap the model left out back on the path", async () => {
    await job("1", [must("Kubernetes"), must("Terraform")]);
    const { llm } = llmOf([{ skill: "Terraform", why: "First.", effort: "1 week", resources: [] }]);
    await generatePath(TEST_PROFILE_ID, { now: NOW, llm, fetcher: down });
    const steps = pathStepsSchema.parse((await prisma().intelLearningPath.findFirstOrThrow()).steps);
    expect(steps.map((step) => step.skill)).toEqual(["Terraform", "Kubernetes"]);
    expect(steps[1]!.why).toMatch(/Asked for by 1 of your matched job/);
  });

  it("is made only when there's none or the top five changed, and says so when there are no gaps", async () => {
    const { llm, run } = llmOf([]);
    expect(await generatePath(TEST_PROFILE_ID, { now: NOW, llm, fetcher: down })).toMatchObject({ generated: false, reason: "no-gaps" });
    await job("1", [must("A"), must("B"), must("C"), must("D"), must("E")]);
    expect(await generatePath(TEST_PROFILE_ID, { now: NOW, llm, fetcher: down })).toMatchObject({ generated: true });
    // The same gaps, a new fetch: nothing to say again.
    expect(await generatePath(TEST_PROFILE_ID, { now: NOW, llm, fetcher: down })).toMatchObject({ generated: false, reason: "unchanged" });
    expect(run).toHaveBeenCalledOnce();
    // A reshuffle inside the top five isn't a change: another job asks for E.
    await job("2", [must("E")]);
    expect(await generatePath(TEST_PROFILE_ID, { now: NOW, llm, fetcher: down })).toMatchObject({ reason: "unchanged" });
    // A new skill that enters the top five is.
    await job("3", [must("F")], 100);
    await job("4", [must("F")], 100);
    await job("5", [must("F")], 100);
    expect(await generatePath(TEST_PROFILE_ID, { now: NOW, llm, fetcher: down })).toMatchObject({ generated: true });
    expect(run).toHaveBeenCalledTimes(2);
    expect(await prisma().intelLearningPath.count()).toBe(2);
  });

  it("can be asked for again by hand", async () => {
    await job("1", [must("A")]);
    const { llm, run } = llmOf([]);
    await generatePath(TEST_PROFILE_ID, { now: NOW, llm, fetcher: down });
    await generatePath(TEST_PROFILE_ID, { now: NOW, llm, fetcher: down, force: true });
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("what the path is based on", () => {
  it("is the top five as a set", () => {
    const gaps = ["e", "d", "c", "b", "a", "z"].map((key) => ({ key }));
    expect(basisOf(gaps)).toEqual(["a", "b", "c", "d", "e"]);
    expect(basisChanged(["a", "b"], ["a", "b"])).toBe(false);
    expect(basisChanged(["a", "b"], ["a", "c"])).toBe(true);
    expect(basisChanged([], ["a"])).toBe(true);
  });
});

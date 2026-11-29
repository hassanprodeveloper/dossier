import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestClient, resetDatabase } from "@/test/db";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
const queue = vi.hoisted(() => ({ jobs: [] as { id: string; type: string; input: unknown }[], startJob: vi.fn() }));
vi.mock("@/lib/jobs/runner", () => ({
  defineJob: <T>(definition: T) => definition,
  findUnfinishedJobs: async () => queue.jobs,
  startJob: queue.startJob,
}));

const { startRun } = await import("./start");
const { saveIntelConfig } = await import("./settings");

const prisma = () => db.client!;

beforeEach(async () => {
  await resetDatabase(prisma());
  queue.jobs = [];
  queue.startJob.mockReset();
  queue.startJob.mockImplementation(async () => {
    queue.jobs = [{ id: "job-1", type: "intel-run", input: {} }];
    return "job-1";
  });
});
afterAll(() => prisma().$disconnect());

describe("starting a run", () => {
  it("does nothing while the module is off", async () => {
    expect(await startRun("manual")).toBeNull();
    expect(queue.startJob).not.toHaveBeenCalled();
  });

  it("starts one run however many ask at once, and the others follow it", async () => {
    await saveIntelConfig({ enabled: true });
    const results = await Promise.all([startRun("manual"), startRun("scheduled"), startRun("manual")]);
    expect(queue.startJob).toHaveBeenCalledOnce();
    expect(results.filter((result) => result?.started)).toHaveLength(1);
    expect(results.every((result) => result?.jobId === "job-1")).toBe(true);
    expect(await prisma().intelRun.count()).toBe(1);
  });
});

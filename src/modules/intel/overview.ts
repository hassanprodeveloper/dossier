import "server-only";

import { prisma } from "@/lib/prisma";

/** The figures at the top of the module's first screen. */
export async function loadOverview(): Promise<{ label: string; value: number }[]> {
  const [open, closed, runs, sites] = await Promise.all([
    prisma.intelJob.count({ where: { status: "open" } }),
    prisma.intelJob.count({ where: { status: "closed" } }),
    prisma.intelRun.count(),
    prisma.intelSite.count(),
  ]);
  return [
    { label: "Open jobs", value: open },
    { label: "Closed jobs", value: closed },
    { label: "Runs", value: runs },
    { label: "Sites added", value: sites },
  ];
}

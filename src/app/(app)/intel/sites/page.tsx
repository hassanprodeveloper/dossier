import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import { findLatestJob } from "@/lib/jobs/runner";
import { requireIntel } from "@/modules/intel/guard";
import { siteJobKey } from "@/modules/intel/jobs";
import { STRATEGIES } from "@/modules/intel/sites/recipe";
import { listSites } from "@/modules/intel/sites/store";

import { SitesScreen } from "./sites-screen";

export const metadata: Metadata = { title: "Sites" };

export default async function SitesPage() {
  await requireIntel();
  const sites = await listSites();
  const learning = await Promise.all(
    sites.map(async (site) => {
      const job = site.status === "learning" ? await findLatestJob(siteJobKey(site.id)) : null;
      return [site.id, job && (job.status === "QUEUED" || job.status === "RUNNING") ? job.id : null] as const;
    }),
  );
  const strategies = Object.fromEntries(STRATEGIES.map((strategy) => [strategy.id, strategy.label]));
  return (
    <>
      <PageHeader
        title="Sites"
        description="Add a company's careers page, or any page that lists jobs. Dossier looks at it, works out how to read its jobs, proves that on the page and then reads it on every fetch."
      />
      <SitesScreen sites={sites} learningJobs={Object.fromEntries(learning)} strategies={strategies} />
    </>
  );
}

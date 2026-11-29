import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { Card } from "@/components/ui/card";
import { loadOverview } from "@/modules/intel/overview";
import { loadIntelConfig } from "@/modules/intel/settings";

export const metadata: Metadata = { title: "Job intelligence" };

export default async function IntelOverviewPage() {
  const config = await loadIntelConfig();
  if (!config.enabled) {
    return (
      <>
        <PageHeader title="Job intelligence" description="Gathers jobs from many places into one pool, matches them with your skills and shows what to learn next." />
        <div className="max-w-[760px] px-10 pb-[72px]">
          <Card className="flex flex-col gap-2">
            <p className="text-field">It&rsquo;s switched off, so nothing runs.</p>
            <Link href="/intel/settings" className="text-primary underline">
              Set it up in Settings
            </Link>
          </Card>
        </div>
      </>
    );
  }
  const overview = await loadOverview();
  return (
    <>
      <PageHeader title="Job intelligence" description="Gathers jobs from many places into one pool, matches them with your skills and shows what to learn next." />
      <div className="grid max-w-[760px] grid-cols-2 gap-3 px-10 pb-[72px] sm:grid-cols-4">
        {overview.map((figure) => (
          <Card key={figure.label} className="flex flex-col gap-1 p-4">
            <span className="text-meta text-muted">{figure.label}</span>
            <span className="font-serif text-title">{figure.value}</span>
          </Card>
        ))}
      </div>
    </>
  );
}

import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import { listProfiles } from "@/lib/profiles";
import { loadIntelConfig } from "@/modules/intel/settings";

import { SettingsForm } from "./settings-form";

export const metadata: Metadata = { title: "Intelligence settings" };

export default async function IntelSettingsPage() {
  const [config, profiles] = await Promise.all([loadIntelConfig(), listProfiles()]);
  return (
    <>
      <PageHeader
        title="Job intelligence"
        description="Fetches jobs twice a day, groups the same job from different sites, matches them against your skills and works out what to learn. Everything here is optional, and off until you switch it on."
      />
      <SettingsForm initial={config} profiles={profiles} />
    </>
  );
}

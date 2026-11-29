import { LiveRefresh } from "@/modules/intel/ui/live-refresh";

import { IntelSubnav } from "./subnav";

/** The job intelligence module's screens share one row of tabs, and refresh themselves as the pipeline works. */
export default function IntelLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <IntelSubnav />
      <LiveRefresh />
      {children}
    </>
  );
}

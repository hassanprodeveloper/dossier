import { IntelSubnav } from "./subnav";

/** The job intelligence module's screens share one row of tabs. */
export default function IntelLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <IntelSubnav />
      {children}
    </>
  );
}

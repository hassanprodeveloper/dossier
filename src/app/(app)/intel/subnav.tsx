"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { cn } from "@/lib/cn";

const TABS = [
  { href: "/intel", label: "Overview", exact: true },
  { href: "/intel/jobs", label: "Jobs" },
  { href: "/intel/matched", label: "Matched" },
  { href: "/intel/gaps", label: "Skill gaps" },
  { href: "/intel/skills", label: "Market skills" },
  { href: "/intel/path", label: "Learning path" },
  { href: "/intel/sites", label: "Sites" },
  { href: "/intel/runs", label: "Runs" },
  { href: "/intel/settings", label: "Settings" },
] as const;

/** The module's screens, as tabs under the page bar. */
export function IntelSubnav() {
  const pathname = usePathname() ?? "";
  return (
    <nav aria-label="Job intelligence" className="flex flex-wrap gap-x-5 gap-y-1 border-b border-line px-10">
      {TABS.map((tab) => {
        const active = "exact" in tab ? pathname === tab.href : pathname === tab.href || pathname.startsWith(`${tab.href}/`);
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className={cn("-mb-px border-b-2 py-2.5 text-sm", active ? "border-primary font-medium text-ink" : "border-transparent text-muted hover:text-ink")}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}

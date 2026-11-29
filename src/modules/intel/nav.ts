import "server-only";

import { logServerError } from "@/lib/log";

import { intelEnabled } from "./settings";

/** What the module adds to the sidebar: its one link while it's on, nothing otherwise (and never an error). */
export async function intelNavLinks(): Promise<{ href: string; label: string }[]> {
  try {
    return (await intelEnabled()) ? [{ href: "/intel", label: "Intelligence" }] : [];
  } catch (error) {
    logServerError("intel", error);
    return [];
  }
}

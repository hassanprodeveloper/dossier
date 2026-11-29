import "server-only";

import { notFound } from "next/navigation";

import { intelEnabled } from "./settings";

/** Every screen of the module but its first and its settings: while it's off, there's nothing here. */
export async function requireIntel(): Promise<void> {
  if (!(await intelEnabled())) notFound();
}

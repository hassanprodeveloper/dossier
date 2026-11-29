"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Events worth redrawing the screen for; a stage finishing is too frequent. */
const REFRESH_ON = new Set(["run.finished", "job.created", "job.updated", "job.closed", "match.changed", "company.researched", "aggregates.changed", "path.generated"]);
const DEBOUNCE_MS = 800;

/**
 * Keeps the module's screens current without a reload: listens to the
 * pipeline's events and asks the server to render the page again, at most
 * once in a short while. Nothing breaks when the stream can't be opened: the
 * page is just as it was loaded.
 */
export function LiveRefresh() {
  const router = useRouter();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const source = new EventSource("/api/intel/events");
    source.onmessage = (message: MessageEvent<string>) => {
      try {
        const { type } = JSON.parse(message.data) as { type: string };
        if (!REFRESH_ON.has(type)) return;
        clearTimeout(timer);
        timer = setTimeout(() => router.refresh(), DEBOUNCE_MS);
      } catch {
        // Not an event of ours.
      }
    };
    return () => {
      clearTimeout(timer);
      source.close();
    };
  }, [router]);
  return null;
}

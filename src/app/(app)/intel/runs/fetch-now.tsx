"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { toastResult } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { useJob } from "@/hooks/use-job";

import { fetchNow } from "../actions";

/** "Fetch now", and the run's steps as they happen. */
export function FetchNow({ runningJobId }: { runningJobId: string | null }) {
  const router = useRouter();
  const [jobId, setJobId] = useState<string | null>(runningJobId);
  const [pending, start] = useTransition();
  const job = useJob(jobId, 0, (update) => {
    if (update.status === "DONE" || update.status === "FAILED") router.refresh();
  });
  const busy = pending || (jobId !== null && job?.status !== "DONE" && job?.status !== "FAILED");
  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        variant="primary"
        disabled={busy}
        onClick={() =>
          start(async () => {
            const result = toastResult(await fetchNow({}));
            if (result.ok) setJobId(result.data.jobId);
          })
        }
      >
        {busy ? "Fetching…" : "Fetch now"}
      </Button>
      {job && (
        <span className="text-meta text-muted" aria-live="polite">
          {job.status === "FAILED" ? (job.error ?? "The run failed.") : job.status === "DONE" ? "Done." : (job.step ?? "Starting")}
        </span>
      )}
    </div>
  );
}

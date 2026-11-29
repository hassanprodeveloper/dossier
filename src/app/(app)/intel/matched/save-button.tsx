"use client";

import { useState, useTransition } from "react";

import { toastResult } from "@/components/toast";
import { Button } from "@/components/ui/button";

import { saveToPositions } from "../actions";

/** "Save to Positions", once. */
export function SaveButton({ jobId }: { jobId: string }) {
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();
  return (
    <Button
      variant="secondary"
      size="sm"
      disabled={pending || saved}
      onClick={() =>
        start(async () => {
          if (toastResult(await saveToPositions({ jobId })).ok) setSaved(true);
        })
      }
    >
      {saved ? "Saved" : "Save to Positions"}
    </Button>
  );
}

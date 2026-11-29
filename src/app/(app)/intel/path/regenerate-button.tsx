"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

import { toastResult } from "@/components/toast";
import { Button } from "@/components/ui/button";

import { regeneratePath } from "../actions";

export function RegenerateButton() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      variant="secondary"
      disabled={pending}
      onClick={() =>
        start(async () => {
          toastResult(await regeneratePath({}));
          router.refresh();
        })
      }
    >
      {pending ? "Writing…" : "Write it again"}
    </Button>
  );
}

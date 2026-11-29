"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { action, ActionError } from "@/lib/action";
import { backendSchema, intelConfigSchema } from "@/modules/intel/config";
import { llmFor, LlmError } from "@/modules/intel/llm";
import { loadIntelConfig, saveIntelConfig } from "@/modules/intel/settings";
import { startRun } from "@/modules/intel/start";

/** Saves the module's settings. */
export const saveSettings = action(intelConfigSchema, async (config, { toast }) => {
  await saveIntelConfig(config);
  revalidatePath("/intel", "layout");
  toast("Saved.");
  return null;
});

const smokeSchema = z.object({ answer: z.string(), sum: z.number(), ok: z.boolean() });

/** The test prompt: a backend answers a tiny question in the module's JSON shape, validated, and the answer is shown. */
export const testBackend = action(z.object({ backend: backendSchema }), async ({ backend }) => {
  const saved = await loadIntelConfig();
  // The chosen backend for every task, so the test uses exactly it.
  const llm = await llmFor("smoke-test", { config: { ...saved, backend: { default: backend, perTask: {} } } });
  const started = performance.now();
  try {
    const data = await llm.run({
      system: "You answer with JSON only.",
      prompt: 'Reply with JSON: {"answer": the capital of France as a string, "sum": 2 + 3 as a number, "ok": true}.',
      schema: smokeSchema,
    });
    return { data, seconds: Math.round((performance.now() - started) / 100) / 10 };
  } catch (error) {
    if (error instanceof LlmError) throw new ActionError(error.message);
    throw error;
  }
});

/** "Fetch now": starts a run by hand and gives the job to follow; a run already under way is followed instead. */
export const fetchNow = action(z.object({}), async () => {
  const started = await startRun("manual");
  if (!started) throw new ActionError("Job intelligence is switched off.");
  revalidatePath("/intel/runs");
  return started;
});

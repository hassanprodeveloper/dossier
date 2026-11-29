import "server-only";

import { prisma } from "@/lib/prisma";

import { DEFAULT_CONFIG, intelConfigSchema, SETTING_KEY, type IntelConfig } from "./config";

/** The saved settings, with the defaults for whatever isn't saved or can't be read. */
export async function loadIntelConfig(): Promise<IntelConfig> {
  const row = await prisma.setting.findUnique({ where: { key: SETTING_KEY } });
  if (!row) return DEFAULT_CONFIG;
  try {
    return intelConfigSchema.parse(JSON.parse(row.value));
  } catch {
    return DEFAULT_CONFIG;
  }
}

/** Saves `changes` over the saved settings, checked; gives the result. */
export async function saveIntelConfig(changes: Partial<IntelConfig>): Promise<IntelConfig> {
  const next = intelConfigSchema.parse({ ...(await loadIntelConfig()), ...changes });
  const value = JSON.stringify(next);
  await prisma.setting.upsert({ where: { key: SETTING_KEY }, create: { key: SETTING_KEY, value }, update: { value } });
  return next;
}

/** Whether the module is switched on. Everything of the module's asks this first. */
export async function intelEnabled(): Promise<boolean> {
  return (await loadIntelConfig()).enabled;
}

import type { IntelConfig } from "../config";
import { cityKey } from "../pool/text";

type Facts = { remote: boolean | null; place: string; employmentType: string };
export type FilterResult = { ok: true } | { ok: false; reason: string };

const lower = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();

/** Whether a job's place is one of the places on-site jobs are wanted in ("Lahore" matches "Gulberg, Lahore, Pakistan"). */
const inWantedPlace = (place: string, wanted: readonly string[]): boolean => {
  const text = lower(place);
  const city = cityKey(place);
  return wanted.some((name) => {
    const target = lower(name).trim();
    return target !== "" && (text.includes(target) || city === target);
  });
};

/**
 * The hard filters, before anything is scored (they cost nothing): remote
 * jobs from anywhere, on-site jobs only in the chosen places, and the chosen
 * kinds of employment. A job that doesn't say where it is, or its kind, isn't
 * ruled out unless the settings say so: it may well fit, and scoring weighs it.
 */
export function passesFilters(job: Facts, filters: IntelConfig["filters"]): FilterResult {
  if (job.remote === true) {
    if (!filters.remote) return { ok: false, reason: "Remote jobs are switched off." };
  } else if (job.place.trim() !== "") {
    // On-site, or not said to be remote, in a named place.
    if (!inWantedPlace(job.place, filters.onsitePlaces)) {
      return { ok: false, reason: filters.onsitePlaces.length > 0 ? `On-site outside ${filters.onsitePlaces.join(", ")} (${job.place}).` : "On-site jobs are switched off." };
    }
  }
  if (job.employmentType === "unknown") {
    if (!filters.allowUnknownEmployment) return { ok: false, reason: "It doesn't say whether it's full-time or part-time." };
  } else if (!(filters.employmentTypes as readonly string[]).includes(job.employmentType)) {
    return { ok: false, reason: `${job.employmentType} jobs are switched off.` };
  }
  return { ok: true };
}

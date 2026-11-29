import { createHash } from "node:crypto";

import { cityKey, companyKey, titleKey } from "@/lib/dedupe";

import type { EmploymentType } from "../config";

export { cityKey, companyKey, titleKey };

/** Words that say a level: postings for different levels are different jobs (Dossier's own list, in src/lib/dedupe.ts, isn't exported). */
const LEVEL_WORDS = new Set([
  "intern", "internship", "trainee", "praktikum", "werkstudent", "apprentice",
  "junior", "jr", "entry", "graduate", "associate",
  "mid", "intermediate",
  "senior", "sr", "lead", "principal", "staff", "head", "director", "chief", "vp", "manager",
]);

const wordsOf = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

/** The level words in a title, sorted: two titles with different ones are different jobs. */
export const levelKey = (title: string): string =>
  wordsOf(title)
    .filter((word) => LEVEL_WORDS.has(word))
    .toSorted()
    .join(" ");

/** How alike two titles are, 0 to 1: the Sørensen–Dice overlap of their words, after Dossier's own title clean-up. */
export function titleSimilarity(a: string, b: string): number {
  const one = new Set(titleKey(a).split(" ").filter(Boolean));
  const other = new Set(titleKey(b).split(" ").filter(Boolean));
  if (one.size === 0 || other.size === 0) return 0;
  let shared = 0;
  for (const word of one) if (other.has(word)) shared++;
  return (2 * shared) / (one.size + other.size);
}

/** A hash of what scoring reads, so a job that didn't change isn't scored again. */
export function contentHash(job: { title: string; company: string; place: string; remote: boolean | null; employmentType: string; description: string }): string {
  return createHash("sha256")
    .update([job.title, job.company, job.place, String(job.remote), job.employmentType, job.description.slice(0, 8000)].join("\u0000"))
    .digest("hex")
    .slice(0, 32);
}

const FULL = /\b(full[\s-]?time|permanent|vollzeit)\b/i;
const PART = /\b(part[\s-]?time|teilzeit)\b/i;
const CONTRACT = /\b(contract(or)?|freelance|fixed[\s-]term|temporary|temp)\b/i;
const INTERN = /\b(intern(ship)?|trainee|apprentice(ship)?|praktikum|werkstudent)\b/i;

/**
 * The employment type a posting says, by rules: its title first, then the
 * start of its text. A posting that names both full-time and part-time, or
 * none, is "unknown" (the language model may read it, when the task is on).
 */
export function detectEmploymentType(title: string, description: string): EmploymentType {
  const decide = (text: string): EmploymentType | null => {
    const found = [FULL.test(text) && "full-time", PART.test(text) && "part-time", INTERN.test(text) && "internship", CONTRACT.test(text) && "contract"].filter(Boolean) as EmploymentType[];
    if (found.length === 1) return found[0]!;
    // "Full-time or part-time" is no answer; "contract, full-time" is a contract.
    if (found.length === 2 && found.includes("contract") && found.includes("full-time")) return "contract";
    return null;
  };
  return decide(title) ?? decide(description.slice(0, 2500)) ?? "unknown";
}

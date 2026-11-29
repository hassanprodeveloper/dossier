import { describe, expect, it } from "vitest";

import { DEFAULT_CONFIG } from "../config";
import { passesFilters } from "./filters";
import { skillsFromBreakdown } from "./match";

const filters = DEFAULT_CONFIG.filters;
const job = (over: object = {}) => ({ remote: false as boolean | null, place: "Lahore, Pakistan", employmentType: "full-time", ...over });

describe("the hard filters", () => {
  it("let remote jobs through from anywhere, and on-site jobs only in the wanted places", () => {
    expect(passesFilters(job({ remote: true, place: "Berlin" }), filters)).toEqual({ ok: true });
    expect(passesFilters(job({ place: "Gulberg, Lahore" }), filters)).toEqual({ ok: true });
    expect(passesFilters(job({ place: "Karachi, Pakistan" }), filters)).toMatchObject({ ok: false, reason: expect.stringContaining("outside Lahore") });
  });

  it("can switch remote off, and on-site off entirely", () => {
    expect(passesFilters(job({ remote: true }), { ...filters, remote: false })).toMatchObject({ ok: false });
    expect(passesFilters(job(), { ...filters, onsitePlaces: [] })).toMatchObject({ ok: false, reason: "On-site jobs are switched off." });
  });

  it("keeps a job that doesn't say where it is, rather than hide a possible fit", () => {
    expect(passesFilters(job({ remote: null, place: "" }), filters)).toEqual({ ok: true });
  });

  it("filters by employment type, and by whether an unstated one is allowed", () => {
    expect(passesFilters(job({ employmentType: "part-time" }), filters)).toEqual({ ok: true });
    expect(passesFilters(job({ employmentType: "internship" }), filters)).toMatchObject({ ok: false });
    expect(passesFilters(job({ employmentType: "unknown" }), filters)).toEqual({ ok: true });
    expect(passesFilters(job({ employmentType: "unknown" }), { ...filters, allowUnknownEmployment: false })).toMatchObject({ ok: false });
  });
});

describe("skills from a score's breakdown", () => {
  const breakdown = {
    factors: [],
    cap: null,
    requirements: [
      { text: "3+ years of React", mustHave: true, covered: true, evidence: "x", skill: "React" },
      { text: "Kubernetes in production", mustHave: true, covered: false, evidence: null, skill: "Kubernetes" },
      { text: "Experience with GraphQL is a plus", mustHave: false, covered: false, evidence: null, skill: "GraphQL" },
      { text: "graphql schemas", mustHave: true, covered: false, evidence: null, skill: "GraphQL" },
      { text: "Good communication", mustHave: false, covered: false, evidence: null, skill: null },
    ],
  };

  it("splits covered from missing, with severity, counting a skill asked for twice once, as its stricter kind", () => {
    const { matched, gaps } = skillsFromBreakdown(breakdown);
    expect(matched).toEqual(["React"]);
    expect(gaps).toEqual([
      { name: "Kubernetes", severity: "must" },
      { name: "GraphQL", severity: "must" },
      { name: "Good communication", severity: "nice" },
    ]);
  });

  it("gives nothing for a score without a breakdown", () => {
    expect(skillsFromBreakdown(null)).toEqual({ matched: [], gaps: [] });
    expect(skillsFromBreakdown({ nonsense: true })).toEqual({ matched: [], gaps: [] });
  });
});

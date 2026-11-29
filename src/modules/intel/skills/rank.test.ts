import { describe, expect, it } from "vitest";

import { activeInWeek, DAY_MS, gapSeries, losingDemand, marketTrends, type PoolJob, rankGaps, recency, snapshotRows, weekStart, weeksUntil, WEEK_MS } from "./rank";

const NOW = new Date("2026-12-02T12:00:00Z"); // a Wednesday
const days = (n: number) => new Date(NOW.getTime() - n * DAY_MS);

const job = (id: string, over: Partial<PoolJob> = {}): PoolJob => ({
  id,
  title: `Job ${id}`,
  firstSeenAt: NOW,
  closedAt: null,
  score: 100,
  listed: true,
  gaps: new Map(),
  asked: new Map(),
  ...over,
});
const gaps = (...entries: [string, "must" | "nice"][]) => new Map(entries.map(([name, severity]) => [name.toLowerCase(), { name, severity }]));

describe("weeks", () => {
  it("start on Monday, in UTC", () => {
    expect(weekStart(NOW).toISOString()).toBe("2026-11-30T00:00:00.000Z");
    expect(weekStart(new Date("2026-11-29T23:59:59Z")).toISOString()).toBe("2026-11-23T00:00:00.000Z");
    expect(weeksUntil(NOW, 3).map((w) => w.toISOString().slice(0, 10))).toEqual(["2026-11-16", "2026-11-23", "2026-11-30"]);
  });

  it("know whether a job was listed in one", () => {
    const monday = weekStart(NOW);
    expect(activeInWeek({ firstSeenAt: days(1), closedAt: null }, monday)).toBe(true);
    expect(activeInWeek({ firstSeenAt: new Date(monday.getTime() + WEEK_MS), closedAt: null }, monday)).toBe(false);
    expect(activeInWeek({ firstSeenAt: days(30), closedAt: new Date(monday.getTime() - 1) }, monday)).toBe(false);
    expect(activeInWeek({ firstSeenAt: days(30), closedAt: monday }, monday)).toBe(true);
  });

  it("weight a job by how recent it is, halving every 30 days", () => {
    expect(recency(NOW, NOW)).toBe(1);
    expect(recency(days(30), NOW)).toBeCloseTo(0.5);
    expect(recency(days(60), NOW)).toBeCloseTo(0.25);
    expect(recency(new Date(NOW.getTime() + DAY_MS), NOW)).toBe(1);
  });
});

describe("the central skill gaps", () => {
  it("rank by how many matched jobs ask, weighted by their score and recency", () => {
    const ranked = rankGaps(
      [
        job("1", { gaps: gaps(["Kubernetes", "must"], ["Terraform", "nice"]) }),
        job("2", { gaps: gaps(["Kubernetes", "must"]) }),
        job("3", { score: 50, gaps: gaps(["Terraform", "must"], ["Rust", "nice"]) }),
        job("4", { firstSeenAt: days(60), gaps: gaps(["Rust", "must"]) }),
      ],
      NOW,
    );
    expect(ranked.map((rank) => [rank.name, rank.jobCount, Math.round(rank.weighted * 100) / 100])).toEqual([
      ["Kubernetes", 2, 2],
      ["Terraform", 2, 1.5],
      ["Rust", 2, 0.75],
    ]);
    expect(ranked[1]!.mustCount).toBe(1);
    expect(ranked[0]!.jobs.map((entry) => entry.id)).toEqual(["1", "2"]);
  });

  it("leave out closed jobs and jobs that aren't listed matches", () => {
    const ranked = rankGaps([job("1", { closedAt: days(1), gaps: gaps(["A", "must"]) }), job("2", { listed: false, gaps: gaps(["B", "must"]) }), job("3", { gaps: gaps(["C", "nice"]) })], NOW);
    expect(ranked.map((rank) => rank.name)).toEqual(["C"]);
  });

  it("break ties by must-haves, then name", () => {
    const ranked = rankGaps([job("1", { gaps: gaps(["Zed", "nice"], ["Alpha", "nice"], ["Mid", "must"]) })], NOW);
    expect(ranked.map((rank) => rank.name)).toEqual(["Mid", "Alpha", "Zed"]);
  });
});

describe("weekly figures", () => {
  const weeks = weeksUntil(NOW, 4);
  it("count a job in every week it was listed, in both scopes", () => {
    const jobs = [
      job("1", { firstSeenAt: days(20), gaps: gaps(["Rust", "must"]), asked: new Map([["rust", "Rust"], ["react", "React"]]) }),
      job("2", { firstSeenAt: days(2), closedAt: null, listed: false, asked: new Map([["react", "React"]]) }),
    ];
    const rows = snapshotRows(jobs, weeks, NOW);
    const count = (scope: string, skill: string) => weeks.map((week) => rows.find((row) => row.scope === scope && row.skill === skill && row.week.getTime() === week.getTime())?.jobCount ?? 0);
    expect(count("pool", "react")).toEqual([1, 1, 1, 2]);
    expect(count("matched", "rust")).toEqual([1, 1, 1, 1]);
    // An unlisted job's gaps are not demand for a gap.
    expect(rows.filter((row) => row.scope === "matched").every((row) => row.skill === "rust")).toBe(true);
    expect(gapSeries(rows, "rust", weeks)).toEqual([1, 1, 1, 1]);
  });
});

describe("the market's skills", () => {
  const weeks = weeksUntil(NOW, 8);
  const row = (skill: string, label: string, counts: number[]) =>
    counts.map((jobCount, index) => ({ skill, label, week: weeks[index]!, scope: "pool" as const, jobCount, weightedScore: jobCount })).filter((entry) => entry.jobCount > 0);

  it("finds rising and declining skills by the last four weeks against the four before", () => {
    const rows = [...row("rust", "Rust", [1, 1, 1, 1, 4, 4, 5, 5]), ...row("jquery", "jQuery", [6, 6, 5, 5, 2, 2, 1, 1]), ...row("sql", "SQL", [5, 5, 5, 5, 5, 5, 5, 5])];
    const { rising, declining, enoughHistory } = marketTrends(rows, weeks);
    expect(enoughHistory).toBe(true);
    expect(rising.map((trend) => trend.label)).toEqual(["Rust"]);
    expect(declining.map((trend) => trend.label)).toEqual(["jQuery"]);
    expect(rising[0]!.series).toEqual([1, 1, 1, 1, 4, 4, 5, 5]);
  });

  it("treats a skill that's new this month, with enough jobs, as rising", () => {
    const { rising } = marketTrends(row("llm", "LLM", [0, 0, 0, 0, 3, 3, 4, 4]).concat(row("sql", "SQL", [3, 3, 3, 3, 3, 3, 3, 3])), weeks);
    expect(rising.map((trend) => trend.label)).toContain("LLM");
  });

  it("needs evidence: a quiet skill's noise, or too little history, is no trend", () => {
    expect(marketTrends(row("tiny", "Tiny", [0, 0, 0, 0, 1, 0, 1, 0]).concat(row("sql", "SQL", [3, 3, 3, 3, 3, 3, 3, 3])), weeks).rising).toEqual([]);
    const young = marketTrends(row("rust", "Rust", [0, 0, 0, 0, 0, 0, 5, 5]), weeks);
    expect(young.enoughHistory).toBe(false);
    expect(young.rising).toEqual([]);
  });

  it("names the profile's skills whose demand is falling, spelled any way", () => {
    const rows = row("jquery", "jQuery", [6, 6, 5, 5, 2, 2, 1, 1]).concat(row("sql", "SQL", [3, 3, 3, 3, 3, 3, 3, 3]));
    const { declining } = marketTrends(rows, weeks);
    expect(losingDemand(declining, ["JQuery", "Python"]).map((trend) => trend.label)).toEqual(["jQuery"]);
    expect(losingDemand(declining, ["SQL"])).toEqual([]);
  });
});

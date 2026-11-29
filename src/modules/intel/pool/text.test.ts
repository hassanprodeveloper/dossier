import { describe, expect, it } from "vitest";

import { contentHash, detectEmploymentType, levelKey, titleSimilarity } from "./text";

describe("employment type", () => {
  it("reads it from the title first, then the start of the text", () => {
    expect(detectEmploymentType("Part-time Designer", "Full-time benefits apply")).toBe("part-time");
    expect(detectEmploymentType("Designer", "This is a full time role in Lahore.")).toBe("full-time");
    expect(detectEmploymentType("Marketing Intern", "")).toBe("internship");
    expect(detectEmploymentType("Freelance Writer", "")).toBe("contract");
  });

  it("is unknown when the posting says both or neither", () => {
    expect(detectEmploymentType("Designer", "Full-time or part-time, your choice")).toBe("unknown");
    expect(detectEmploymentType("Designer", "We build things.")).toBe("unknown");
  });

  it("calls a full-time contract a contract", () => {
    expect(detectEmploymentType("Engineer (contract, full-time)", "")).toBe("contract");
  });
});

describe("title likeness and levels", () => {
  it("scores identical titles 1, and ignores gender tags", () => {
    expect(titleSimilarity("Senior Frontend Engineer", "senior frontend engineer (m/w/d)")).toBe(1);
    expect(titleSimilarity("Senior Frontend Engineer", "Senior Backend Engineer")).toBeLessThan(0.9);
    expect(titleSimilarity("", "x")).toBe(0);
  });

  it("tells levels apart", () => {
    expect(levelKey("Senior Engineer")).not.toBe(levelKey("Junior Engineer"));
    expect(levelKey("Engineer")).toBe("");
  });
});

describe("the content hash", () => {
  const job = { title: "A", company: "B", place: "C", remote: true, employmentType: "unknown", description: "D" };
  it("changes with what scoring reads and only then", () => {
    expect(contentHash(job)).toBe(contentHash({ ...job }));
    expect(contentHash({ ...job, description: "E" })).not.toBe(contentHash(job));
    expect(contentHash({ ...job, remote: false })).not.toBe(contentHash(job));
  });
});

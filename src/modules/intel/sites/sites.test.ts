import { describe, expect, it } from "vitest";

import { detailText, jobLinks, jobsFromJsonLd, jobsFromList, matchesLinkPattern } from "./extract";
import { checkSiteAddress } from "./policy";
import { listingPages, siteRecipeSchema } from "./recipe";

const BASE = "https://careers.acme.example/jobs";

const jsonLd = (data: unknown) => `<html><head><script type="application/ld+json">${JSON.stringify(data)}</script></head><body></body></html>`;

describe("site addresses", () => {
  it("accept a web address, with or without the scheme, and drop the fragment", () => {
    expect(checkSiteAddress("careers.acme.example/jobs#top")).toEqual({ ok: true, url: "https://careers.acme.example/jobs", host: "careers.acme.example" });
    expect(checkSiteAddress("http://www.acme.example/")).toMatchObject({ ok: true, host: "acme.example" });
  });

  it("refuse other schemes, credentials, non-addresses and sites that forbid automated reading", () => {
    expect(checkSiteAddress("file:///etc/passwd")).toMatchObject({ ok: false });
    expect(checkSiteAddress("https://user:pw@acme.example")).toMatchObject({ ok: false });
    expect(checkSiteAddress("localhost")).toMatchObject({ ok: false });
    expect(checkSiteAddress("not a url")).toMatchObject({ ok: false });
    const blocked = checkSiteAddress("https://www.linkedin.com/jobs/search");
    expect(blocked).toMatchObject({ ok: false });
    expect((blocked as { reason: string }).reason).toMatch(/licensed API/);
    expect(checkSiteAddress("https://uk.indeed.com/")).toMatchObject({ ok: false });
    expect(checkSiteAddress("https://linkedin.com./jobs")).toMatchObject({ ok: false });
  });
});

describe("JSON-LD jobs", () => {
  it("reads title, company, place, remote, type, salary and date", () => {
    const html = jsonLd([
      {
        "@context": "https://schema.org",
        "@type": "JobPosting",
        title: "Backend Engineer",
        description: "<p>Build <b>APIs</b></p>",
        datePosted: "2026-11-20",
        employmentType: "FULL_TIME",
        hiringOrganization: { "@type": "Organization", name: "Acme" },
        jobLocation: { address: { addressLocality: "Lahore", addressCountry: "PK" } },
        baseSalary: { currency: "USD", value: { minValue: 3000, maxValue: 4000, unitText: "MONTH" } },
        url: "/jobs/42",
        identifier: { value: "42" },
      },
      { "@type": "JobPosting", title: "Remote Designer", jobLocationType: "TELECOMMUTE", hiringOrganization: "Acme", description: "Design things." },
    ]);
    const [first, second] = jobsFromJsonLd(html, BASE);
    expect(first).toMatchObject({ title: "Backend Engineer", company: "Acme", place: "Lahore, PK", employmentType: "full-time", salary: "USD 3000–4000 month", url: "https://careers.acme.example/jobs/42", externalId: "careers.acme.example:42" });
    expect(first!.description).toContain("Build");
    expect(first!.postedAt?.toISOString().slice(0, 10)).toBe("2026-11-20");
    expect(second).toMatchObject({ title: "Remote Designer", remote: true, company: "Acme" });
  });

  it("skips a posting without a title, and a page without any", () => {
    expect(jobsFromJsonLd(jsonLd({ "@type": "JobPosting", description: "x" }), BASE)).toEqual([]);
    expect(jobsFromJsonLd("<html><body>nothing</body></html>", BASE)).toEqual([]);
  });
});

describe("a list read by selectors", () => {
  const html = `<ul>
    <li class="job"><a class="t" href="/jobs/1"><h3>Data Analyst</h3></a><span class="loc">Karachi</span><p class="d">Analyse data. Part-time.</p></li>
    <li class="job"><a class="t" href="https://careers.acme.example/jobs/2"><h3>Remote Support</h3></a><span class="loc">Remote</span></li>
    <li class="job"><h3>No link here</h3></li>
  </ul>`;
  const recipe = siteRecipeSchema.parse({ strategy: "html-list", listUrls: [BASE], item: { selector: "li.job", title: "h3", link: "a.t", location: ".loc", description: ".d" }, defaults: { company: "Acme" } });

  it("makes a job of each card with a title and a link, resolving relative links", () => {
    const jobs = jobsFromList(html, BASE, recipe);
    expect(jobs.map((job) => [job.title, job.url, job.place, job.company])).toEqual([
      ["Data Analyst", "https://careers.acme.example/jobs/1", "Karachi", "Acme"],
      ["Remote Support", "https://careers.acme.example/jobs/2", "Remote", "Acme"],
    ]);
    expect(jobs[0]!.employmentType).toBe("part-time");
    expect(jobs[1]!.remote).toBe(true);
  });

  it("finds nothing, rather than failing, for a selector that matches nothing or isn't one", () => {
    expect(jobsFromList(html, BASE, { ...recipe, item: { ...recipe.item!, selector: "li.nope" } })).toEqual([]);
    expect(jobsFromList(html, BASE, { ...recipe, item: { ...recipe.item!, selector: "li[[[" } })).toEqual([]);
    expect(jobsFromList(html, BASE, { ...recipe, item: null })).toEqual([]);
  });
});

describe("links and detail text", () => {
  const html = `<a href="/jobs/1?utm_source=x">One</a><a href="/jobs/1">One again</a><a href="/about">About</a><a href="https://other.example/jobs/9">Elsewhere</a><a href="mailto:a@b.c">Mail</a>`;
  it("keeps the site's own links that match the pattern, once each", () => {
    expect(jobLinks(html, BASE, "/jobs/*")).toEqual(["https://careers.acme.example/jobs/1"]);
    expect(jobLinks(html, BASE, "")).toEqual(["https://careers.acme.example/jobs/1", "https://careers.acme.example/about"]);
    // Regular-expression syntax is only text, and too many wildcards are refused.
    expect(jobLinks(html, BASE, "(unclosed")).toEqual([]);
    expect(jobLinks(html, BASE, "/*/*/*/*")).toEqual([]);
  });

  it("reads a job page by selector, or falls back to its text", () => {
    const page = `<body><nav>Menu</nav><div id="desc">The role.  Details.</div></body>`;
    expect(detailText(page, "#desc")).toBe("The role. Details.");
    expect(detailText(page, "#missing")).toContain("The role");
  });
});

describe("link patterns", () => {
  it("match literally with * for anything but a slash", () => {
    expect(matchesLinkPattern("/jobs/*/apply", "https://x.example/jobs/123/apply")).toBe(true);
    expect(matchesLinkPattern("/jobs/*/apply", "https://x.example/jobs/1/2/apply")).toBe(false);
    expect(matchesLinkPattern("a.b", "axb")).toBe(false);
    expect(matchesLinkPattern("/JOBS/", "https://x.example/jobs/1")).toBe(true);
    expect(matchesLinkPattern("", "anything")).toBe(true);
    expect(matchesLinkPattern("(a+)+$", "aaaaaaaaaaaaaaaaaaaa!")).toBe(false);
  });

  it("refuse more than three wildcards", () => {
    expect(matchesLinkPattern("*a*a*a*a", "aaaa")).toBe(false);
  });

  it("stay fast on the inputs that make a backtracking regex take seconds: a final literal that never appears", () => {
    const worst = `https://x.com/${"a".repeat(1986)}`;
    for (const pattern of ["*a*a*b", "a*a*a*b", "*a*a*a", "/*a*a*b"]) {
      const started = performance.now();
      matchesLinkPattern(pattern, worst);
      expect(performance.now() - started).toBeLessThan(250);
    }
  });
});

describe("a recipe", () => {
  it("lists page 1 and the paginated pages, by parameter or template", () => {
    const paged = siteRecipeSchema.parse({ strategy: "html-list", listUrls: [BASE], pagination: { param: "page", from: 2, maxPages: 3 } });
    expect(listingPages(paged)).toEqual([BASE, `${BASE}?page=2`, `${BASE}?page=3`]);
    const templated = siteRecipeSchema.parse({ strategy: "html-list", listUrls: [BASE], pagination: { param: "https://careers.acme.example/p/{page}", from: 2, maxPages: 2 } });
    expect(listingPages(templated)).toEqual([BASE, "https://careers.acme.example/p/2"]);
    expect(listingPages(siteRecipeSchema.parse({ strategy: "jsonld-page", listUrls: [BASE] }))).toEqual([BASE]);
  });

  it("refuses a list address that isn't a web address, and more pages than the limit", () => {
    expect(siteRecipeSchema.safeParse({ strategy: "jsonld-page", listUrls: ["javascript:alert(1)"] }).success).toBe(false);
    expect(siteRecipeSchema.safeParse({ strategy: "html-list", listUrls: [BASE], pagination: { param: "p", maxPages: 50 } }).success).toBe(false);
  });
});

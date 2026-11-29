import "server-only";

import { parse, type HTMLElement } from "node-html-parser";

import { jobPostingsIn } from "@/lib/portals/jobposting";
import { htmlToText } from "@/lib/startups/text";

import { detectEmploymentType } from "../pool/text";
import type { SiteJob, SiteRecipe } from "./recipe";

// Running a recipe on a page, deterministically. Pure: pages come in, jobs go out.

const MAX_JOBS_PER_PAGE = 200;
const clean = (text: string) => text.replace(/\s+/g, " ").trim();

/** An absolute http(s) address from a possibly relative link, or "". */
export function absolute(link: string | undefined, base: string): string {
  if (!link) return "";
  try {
    const url = new URL(link.trim(), base);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
}

/** A stable id for a job without one of its own: its address, without fragment and tracking. */
function idFromLink(link: string): string {
  try {
    const url = new URL(link);
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) if (/^(utm_|ref$|source$|gclid$|fbclid$)/i.test(key)) url.searchParams.delete(key);
    return url.toString();
  } catch {
    return link;
  }
}

type Json = Record<string, unknown>;
const text = (value: unknown): string => (typeof value === "string" ? clean(value) : "");

/** Where a JobPosting says the job is: its first location's city and country, e.g. "Lahore, Pakistan". */
function placeOf(posting: Json): string {
  const locations = Array.isArray(posting.jobLocation) ? posting.jobLocation : posting.jobLocation ? [posting.jobLocation] : [];
  const first = locations[0] as Json | undefined;
  const address = first?.address;
  if (typeof address === "string") return clean(address);
  const a = (address ?? {}) as Json;
  const country = typeof a.addressCountry === "object" && a.addressCountry ? text((a.addressCountry as Json).name) : text(a.addressCountry);
  return [text(a.addressLocality), text(a.addressRegion), country].filter(Boolean).join(", ");
}

const TYPES: Record<string, string> = { FULL_TIME: "full-time", PART_TIME: "part-time", CONTRACTOR: "contract", TEMPORARY: "contract", INTERN: "internship", PER_DIEM: "contract" };

function salaryOf(posting: Json): string {
  const base = posting.baseSalary as Json | undefined;
  if (!base) return "";
  const value = (base.value ?? {}) as Json;
  const currency = text(base.currency) || text(value.currency);
  const range = [value.minValue, value.maxValue, value.value].filter((entry) => typeof entry === "number" || typeof entry === "string").join("–");
  return range ? [currency, range, text(value.unitText).toLowerCase()].filter(Boolean).join(" ") : "";
}

/** Every JobPosting of schema.org in a page, as jobs; `base` resolves their relative links. */
export function jobsFromJsonLd(html: string, base: string): SiteJob[] {
  return jobPostingsIn(html)
    .slice(0, MAX_JOBS_PER_PAGE)
    .flatMap((posting): SiteJob[] => {
      const title = text(posting.title);
      if (!title) return [];
      const org = posting.hiringOrganization as Json | string | undefined;
      const company = typeof org === "string" ? clean(org) : text(org?.name);
      const url = absolute(text(posting.url) || text((posting.mainEntityOfPage as string | undefined) ?? ""), base) || base;
      const type = text(Array.isArray(posting.employmentType) ? posting.employmentType[0] : posting.employmentType).toUpperCase();
      const description = htmlToText(typeof posting.description === "string" ? posting.description : "");
      const identifier = (posting.identifier ?? {}) as Json;
      const id = text(typeof posting.identifier === "string" ? posting.identifier : identifier.value);
      const posted = text(posting.datePosted);
      const remote = text(posting.jobLocationType).toUpperCase() === "TELECOMMUTE" ? true : null;
      return [
        {
          title,
          url,
          company,
          place: placeOf(posting),
          remote,
          salary: salaryOf(posting),
          employmentType: TYPES[type] ?? detectEmploymentType(title, description),
          postedAt: posted && !Number.isNaN(Date.parse(posted)) ? new Date(posted) : null,
          description,
          externalId: id ? `${new URL(base).host}:${id}` : idFromLink(url),
        },
      ];
    });
}

const pick = (root: HTMLElement, selector: string): HTMLElement | null => {
  if (!selector) return root;
  try {
    return root.querySelector(selector);
  } catch {
    // A selector the parser can't read matches nothing.
    return null;
  }
};

/** Jobs from a page by CSS selectors (the recipe's "html-list"). Cards without a title or a link are skipped. */
export function jobsFromList(html: string, base: string, recipe: Pick<SiteRecipe, "item" | "defaults">): SiteJob[] {
  const item = recipe.item;
  if (!item) return [];
  let cards: HTMLElement[];
  try {
    cards = parse(html).querySelectorAll(item.selector).slice(0, MAX_JOBS_PER_PAGE);
  } catch {
    return [];
  }
  return cards.flatMap((card): SiteJob[] => {
    const titleNode = pick(card, item.title);
    const linkNode = item.link ? pick(card, item.link) : card.tagName === "A" ? card : card.querySelector("a[href]");
    const title = clean(titleNode?.text ?? "");
    const url = absolute(linkNode?.getAttribute("href"), base);
    if (!title || !url) return [];
    const description = item.description ? clean(pick(card, item.description)?.text ?? "") : "";
    const place = item.location ? clean(pick(card, item.location)?.text ?? "") : recipe.defaults.location;
    const company = item.company ? clean(pick(card, item.company)?.text ?? "") : recipe.defaults.company;
    return [
      {
        title,
        url,
        company: company || recipe.defaults.company,
        place: place || recipe.defaults.location,
        remote: recipe.defaults.remote ?? (/\bremote\b/i.test(`${title} ${place}`) ? true : null),
        salary: "",
        employmentType: detectEmploymentType(title, description),
        postedAt: null,
        description,
        externalId: idFromLink(url),
      },
    ];
  });
}

/**
 * Whether `text` contains the pattern's literals in order, each gap between
 * them (`*`) holding no slash. Matched by scanning, never by a regular
 * expression, so no pattern, whoever wrote it, can make it slow: at most
 * three wildcards, and about n² steps for n characters in the worst case.
 */
export function matchesLinkPattern(pattern: string, address: string): boolean {
  if (pattern.length > 200 || (pattern.match(/\*/g) ?? []).length > 3) return false;
  const literals = pattern
    .toLowerCase()
    .split("*")
    .filter((literal) => literal !== "");
  if (literals.length === 0) return true;
  const text = address.toLowerCase().slice(0, 2000);
  for (let start = text.indexOf(literals[0]!); start !== -1; start = text.indexOf(literals[0]!, start + 1)) {
    let position = start + literals[0]!.length;
    let matched = true;
    for (const literal of literals.slice(1)) {
      const found = text.indexOf(literal, position);
      // No later start can do better than the first place the literal is missing.
      if (found === -1) return false;
      const slash = text.indexOf("/", position);
      if (slash !== -1 && found > slash) {
        matched = false;
        break;
      }
      position = found + literal.length;
    }
    if (matched) return true;
  }
  return false;
}

/** The links of a page that a recipe's pattern says are job pages, in page order, without repeats. */
export function jobLinks(html: string, base: string, pattern: string): string[] {
  // A pattern with more wildcards than allowed matches nothing.
  if (pattern && (pattern.match(/\*/g) ?? []).length > 3) return [];
  const links: string[] = [];
  for (const anchor of parse(html).querySelectorAll("a[href]")) {
    const link = idFromLink(absolute(anchor.getAttribute("href"), base));
    // Only addresses of the site itself; a pattern keeps the job pages among them.
    if (!link || new URL(link).host !== new URL(base).host) continue;
    if (pattern && !matchesLinkPattern(pattern, link)) continue;
    if (!links.includes(link)) links.push(link);
    if (links.length >= MAX_JOBS_PER_PAGE) break;
  }
  return links;
}

/** The text of a job's own page: the selector's, or the structured data's, or the page's main text. */
export function detailText(html: string, selector: string): string {
  const root = parse(html);
  if (selector) {
    try {
      const node = root.querySelector(selector);
      if (node) return clean(node.text);
    } catch {
      // Falls through to the page's text.
    }
  }
  return htmlToText(html).slice(0, 12_000);
}

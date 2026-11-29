/** Sites the module won't read, whatever a user adds: their terms forbid automated reading of their pages, or they're not job sources. Use a licensed source (a portal in Settings → Job search) for these. */
const BLOCKED_HOSTS = [
  "linkedin.com",
  "indeed.com",
  "glassdoor.com",
  "facebook.com",
  "instagram.com",
  "x.com",
  "twitter.com",
  "tiktok.com",
  "ziprecruiter.com",
  "monster.com",
] as const;

export type SiteAddress = { ok: true; url: string; host: string } | { ok: false; reason: string };

/** Whether `host` is, or is under, a blocked one. */
export const isBlockedHost = (host: string): boolean => {
  // "linkedin.com." (a trailing dot) is the same host.
  const name = host.toLowerCase().replace(/\.+$/, "");
  return BLOCKED_HOSTS.some((blocked) => name === blocked || name.endsWith(`.${blocked}`));
};

/** An address a user typed, made fit to keep: web only, no sign-in in it, no fragment, and not a blocked site. */
export function checkSiteAddress(input: string): SiteAddress {
  const text = input.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
  } catch {
    return { ok: false, reason: "That doesn't look like a web address." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, reason: "Only web addresses (http or https) can be added." };
  if (url.username || url.password) return { ok: false, reason: "Leave the user name and password out of the address." };
  const host = url.hostname.toLowerCase().replace(/\.+$/, "").replace(/^www\./, "");
  if (!host.includes(".")) return { ok: false, reason: "That doesn't look like a web address." };
  if (isBlockedHost(host)) return { ok: false, reason: `${host} doesn't allow its pages to be read automatically. Use a job portal that has a licensed API (Settings → Job search) for it instead.` };
  url.hash = "";
  return { ok: true, url: url.toString(), host };
}

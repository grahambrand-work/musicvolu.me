// Request limits per visitor (Graham, 2026-12-08, before taking the site password off): stops one
// address from flooding the site and the shared database with page loads or searches. Checked
// in src/proxy.ts before each request. Kept in memory: the site runs as one server, and a restart
// simply forgets the counts. Images and other files don't count (the proxy skips them).

/** The visitor's internet address, as the server's front door (Traefik) saw it. */
export function visitorFrom(h: Headers): string {
  const real = h.get("x-real-ip")?.trim();
  if (real) return real;
  // The last entry is the one the front door added itself; earlier ones can be made up by the visitor.
  const chain = (h.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return chain.at(-1) ?? "unknown";
}

const MINUTE = 60_000;
/** Requests one address may make per minute. A person clicking around uses a small part of this. */
// Link prefetches (the browser loading pages a visitor might click next, many per screen) have
// their own, larger allowance so scrolling a long page never runs into the limit.
export const RATE = { all: 600, prefetch: 3000, search: 150 } as const;

const SEARCH = ["/api/suggest", "/api/artist-search", "/search"];
export const isSearch = (path: string) => SEARCH.some((p) => path === p || path.startsWith(`${p}/`));

/** Addresses inside the server (Docker, the front door itself, this machine). */
function internal(ip: string): boolean {
  const x = ip.replace(/^::ffff:/, "");
  if (x === "::1" || x.startsWith("fc") || x.startsWith("fd") || x.startsWith("fe80")) return true;
  const [a, b] = x.split(".").map(Number);
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** Requests the browser makes in the background while a page is open (link prefetches, page data). */
export function isBackground(h: Headers): boolean {
  return h.has("next-router-prefetch") || h.has("next-router-segment-prefetch") || h.get("rsc") === "1";
}

type Count = { start: number; n: number };
const counts = new Map<string, Count>();

function hit(key: string, now: number): number {
  const c = counts.get(key);
  if (!c || now - c.start >= MINUTE) {
    counts.set(key, { start: now, n: 1 });
    return 1;
  }
  return ++c.n;
}

/** Counts this request. Returns seconds to wait when the address is over a limit, else 0. */
export function overLimit(ip: string, path: string, prefetch = false, now = Date.now()): number {
  // No real address seen (unknown, or the server's own internal network): don't lump everyone together.
  if (ip === "unknown" || internal(ip)) return 0;
  if (counts.size > 100_000) for (const [k, c] of counts) if (now - c.start >= MINUTE) counts.delete(k);
  const bucket = prefetch ? `p:${ip}` : `a:${ip}`;
  const over = hit(bucket, now) > (prefetch ? RATE.prefetch : RATE.all) || (isSearch(path) && hit(`s:${ip}`, now) > RATE.search);
  if (!over) return 0;
  const starts = [counts.get(bucket)?.start ?? now, counts.get(`s:${ip}`)?.start ?? now];
  return Math.max(1, Math.ceil((Math.max(...starts) + MINUTE - now) / 1000));
}

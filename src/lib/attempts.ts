// Limits on password guessing and on emails we send (log-in, sign-up, forgot password, the
// pre-launch password). Counted per visitor (their internet address) and, for log-in, per account,
// on top of the 8-miss account lock in the database. Kept in memory: the site runs as one server,
// and a restart simply forgets old tries.
import "server-only";
import { headers } from "next/headers";

const WINDOW_MS = 15 * 60_000;
/** Misses allowed in 15 minutes before that visitor or account has to wait. */
export const LIMITS = { visitor: 30, account: 10 } as const;
export const TOO_MANY = "Too many tries. Wait 15 minutes and try again, or reset your password.";

const misses = new Map<string, number[]>();

function recent(key: string, now = Date.now()) {
  const list = (misses.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (list.length) misses.set(key, list);
  else misses.delete(key);
  return list;
}

/** The visitor's internet address, as the server's front door (Traefik) saw it. */
export function visitorFrom(h: Headers): string {
  const real = h.get("x-real-ip")?.trim();
  if (real) return real;
  // The last entry is the one the front door added itself; earlier ones can be made up by the visitor.
  const chain = (h.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return chain.at(-1) ?? "unknown";
}

export async function visitor(): Promise<string> {
  return visitorFrom(await headers());
}

/** True when this visitor, or any of these accounts, has used up its tries. */
export function blocked(visitorId: string, accounts: string[] = []): boolean {
  // No address seen (shouldn't happen behind the front door): don't lump everyone together.
  if (visitorId !== "unknown" && recent(`v:${visitorId}`).length >= LIMITS.visitor) return true;
  return accounts.some((a) => a && recent(`a:${a.toLowerCase()}`).length >= LIMITS.account);
}

/** Counts one failed try against the visitor and the accounts. */
export function missed(visitorId: string, accounts: string[] = []) {
  const now = Date.now();
  for (const key of [`v:${visitorId}`, ...accounts.filter(Boolean).map((a) => `a:${a.toLowerCase()}`)]) {
    const list = recent(key, now);
    list.push(now);
    misses.set(key, list);
  }
  // Keep memory small if someone sprays many addresses.
  if (misses.size > 50_000) {
    for (const key of misses.keys()) {
      recent(key, now);
      if (misses.size <= 40_000) break;
    }
  }
}

/** A right password clears that account's misses (the visitor's stay, so spraying many accounts still counts). */
export function succeeded(accounts: string[]) {
  for (const a of accounts) if (a) misses.delete(`a:${a.toLowerCase()}`);
}

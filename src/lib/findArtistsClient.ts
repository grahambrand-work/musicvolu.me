"use client";
// The artist pickers' search from the browser (ArtistPicker, MemberTags): quick results first, then
// the full search's (catalog artists, then new ones in review) with the quick ones that it missed
// after them. `show` is called each time an answer comes back; returns a function that cancels both.
import type { ArtistChoice } from "@/lib/submissions";

const key = (a: ArtistChoice) => (a.id ? `a:${a.id}` : `r:${a.review}`);

export function findArtistsBoth(q: string, show: (list: ArtistChoice[], done: boolean) => void): () => void {
  const ctl = new AbortController();
  const get = (quick: boolean) => fetch(`/api/find-artists?${new URLSearchParams({ q, ...(quick ? { quick: "1" } : {}) })}`, { signal: ctl.signal })
    .then((r) => r.json() as Promise<ArtistChoice[]>).catch(() => null);
  let quick: ArtistChoice[] = [];
  let full: ArtistChoice[] | null = null;
  get(true).then((l) => { if (ctl.signal.aborted || full) return; quick = l ?? []; if (quick.length) show(quick, false); });
  get(false).then((l) => {
    if (ctl.signal.aborted) return;
    full = l ?? [];
    const have = new Set(full.map(key));
    show([...full, ...quick.filter((a) => !have.has(key(a)))].slice(0, 12), true);
  });
  return () => ctl.abort();
}

// Suggestions for the Artist and Featuring tag boxes in edit mode (GET /api/artist-suggest?q=lor),
// Graham 2026-12-10: most popular artists first (public.search_popular, the score search uses),
// then less-known artists whose name starts with the text. Members only. A plain request so the
// browser can cancel an outdated one while typing.
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getViewer } from "@/lib/viewer";

export type ArtistSuggestion = { name: string; detail: string };

export async function GET(request: NextRequest) {
  if (!(await getViewer())) return NextResponse.json([], { status: 401 });
  const sql = db();
  const q = (request.nextUrl.searchParams.get("q") ?? "").trim().replace(/[%_\\]/g, " ").slice(0, 100);
  if (!sql || q.length < 2) return NextResponse.json([]);
  try {
    // Popular artists whose name (or other name) starts with the text, or has a word that does.
    const popular = await sql<{ id: string; name: string; note: string | null; detail: string | null; pop: number }[]>`
      select a.id, a.name, a.disambiguation as note, nullif(concat_ws(' · ', a.disambiguation, a.origin), '') as detail, p.pop
        from (select item_id, max(popularity) as pop from public.search_popular
               where kind = 'artist' and (name ilike ${`${q}%`} or name ilike ${`% ${q}%`})
               group by item_id order by max(popularity) desc limit 8) p
        join public.artists a on a.id = p.item_id
       where not exists (select 1 from public.catalog_removed r where r.id = a.id)
       order by p.pop desc, length(a.name)`;
    type Row = { id: string; name: string; note: string | null; detail: string | null; pop: number };
    let rest: Row[] = [];
    if (popular.length < 8) {
      rest = await sql<{ id: string; name: string; note: string | null; detail: string | null; pop: number }[]>`
        select a.id, a.name, a.disambiguation as note, nullif(concat_ws(' · ', a.disambiguation, a.origin), '') as detail, 0 as pop
          from public.artists a
         where lower(a.name) like ${`${q.toLowerCase()}%`} and a.id <> all(${popular.map((p) => p.id)}::uuid[])
           and not exists (select 1 from public.catalog_removed r where r.id = a.id)
         order by lower(a.name) limit ${8 - popular.length}`;
    }
    // Same name twice: the first (most popular) keeps the plain name, which publishes as the most popular
    // artist of that name; the others add their note, "Name (note)", so publishing picks that one.
    const taken = new Set<string>();
    const out: ArtistSuggestion[] = [...popular, ...rest].map((a) => {
      const k = a.name.toLowerCase(), dup = taken.has(k);
      taken.add(k);
      return { name: dup && a.note ? `${a.name} (${a.note})` : a.name, detail: a.detail ?? "" };
    });
    return NextResponse.json(out);
  } catch (e) {
    console.error("artist suggest:", (e as Error).message);
    return NextResponse.json([]);
  }
}

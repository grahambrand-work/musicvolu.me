// The artist pickers' searches (GET /api/find-artists?q=lorde&quick=1): the quick one (popular
// first, from the search dropdown) shows straight away and the full one fills in the rest
// (src/lib/findArtistsClient.ts). Plain requests rather than a server action, so both run at
// once and an outdated one can be cancelled. Members only, like the forms that use it.
import { NextResponse, type NextRequest } from "next/server";
import { findArtists, quickArtists } from "@/lib/submissions";
import { getViewer } from "@/lib/viewer";

export async function GET(request: NextRequest) {
  const p = request.nextUrl.searchParams;
  const q = (p.get("q") ?? "").slice(0, 100);
  if (!q.trim() || !(await getViewer())) return NextResponse.json([]);
  try {
    return NextResponse.json(await (p.get("quick") === "1" ? quickArtists(q) : findArtists(q)));
  } catch (e) {
    console.error("find-artists:", (e as Error).message);
    return NextResponse.json([]);
  }
}

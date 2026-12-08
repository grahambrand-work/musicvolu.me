// Runs before each page: until launch, everything except the password screen (and Privacy /
// Terms) needs the site password once. Every request also counts toward a per-visitor limit
// (src/lib/rateLimit.ts). See src/lib/gate.ts.
import { NextResponse, type NextRequest } from "next/server";
import { GATE_COOKIE, OPEN_PATHS, gateToken } from "@/lib/gate";
import { overLimit, visitorFrom } from "@/lib/rateLimit";

export async function proxy(request: NextRequest) {
  const password = process.env.SITE_ACCESS_PASSWORD;
  const { pathname, search } = request.nextUrl;
  const wait = overLimit(visitorFrom(request.headers), pathname, request.headers.has("next-router-prefetch"));
  if (wait) {
    return new NextResponse("Too many requests. Wait a minute and try again.", {
      status: 429, headers: { "Retry-After": String(wait), "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  if (password && !OPEN_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    if (request.cookies.get(GATE_COOKIE)?.value !== (await gateToken(password))) {
      const url = request.nextUrl.clone();
      url.pathname = "/gate";
      url.search = pathname === "/" ? "" : `?next=${encodeURIComponent(pathname + search)}`;
      return NextResponse.redirect(url);
    }
  }
  return NextResponse.next();
}

export const config = {
  // Skip images, fonts and other files.
  matcher: ["/((?!_next/static|_next/image|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff2?|mp4|webm)$).*)"],
};

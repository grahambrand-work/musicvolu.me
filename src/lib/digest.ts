// The daily review digest (Graham, 2026-12-04): every day at 8am Central, one email to
// graham@noteworthy.my with how many edits wait in each review stage and how many went live in
// the last 24 hours, plus new musicvolu.me sign-ups in the last 24 hours. Nothing is sent when every number is 0. Started by src/instrumentation.ts.
import "server-only";
import { db } from "./db";
import { sendMail, siteUrl } from "./mail";

const TO = process.env.DIGEST_TO ?? "graham@noteworthy.my";
const ZONE = "America/Chicago";

type Counts = { needs_review: number; in_review: number; changes_requested: number; final_review: number; published: number; new_users: number };

export async function digestCounts(): Promise<Counts | null> {
  const sql = db();
  if (!sql) return null;
  const [c] = await sql<Counts[]>`
    select count(*) filter (where status = 'needs_review')::int as needs_review,
           count(*) filter (where status = 'in_review')::int as in_review,
           count(*) filter (where status = 'changes_requested')::int as changes_requested,
           count(*) filter (where status = 'final_review')::int as final_review,
           count(*) filter (where status = 'published' and published_at > now() - interval '24 hours')::int as published
      from musicvolume.submissions
     where status in ('needs_review', 'in_review', 'changes_requested', 'final_review') or published_at > now() - interval '24 hours'`;
  const [u] = await sql<{ n: number }[]>`
    select count(*)::int as n from musicvolume.members
     where role <> 'system' and created_at > now() - interval '24 hours'`;
  return { ...c, new_users: u.n };
}

export async function sendDigest() {
  const c = await digestCounts();
  if (!c) return "no database";
  if (Object.values(c).every((n) => n === 0)) return "all zero, not sent";
  const lines = [
    `Needs review: ${c.needs_review}`,
    `In review: ${c.in_review}`,
    `Changes requested: ${c.changes_requested}`,
    `Final review: ${c.final_review}`,
    `Published in the last 24 hours: ${c.published}`,
    `New users in the last 24 hours: ${c.new_users}`,
  ];
  const date = new Intl.DateTimeFormat("en-US", { timeZone: ZONE, weekday: "long", month: "long", day: "numeric" }).format(new Date());
  await sendMail({
    to: TO,
    subject: `Review digest for ${date}`,
    heading: "Your daily review digest",
    body: lines.join("\n"),
    button: "Open the review board",
    link: siteUrl("/review"),
    footer: "Sent every day at 8am Central. It's skipped on days when every number is 0.",
  });
  return "sent";
}

// Today's date and hour in Central time, e.g. ["2026-12-04", 8].
function chicagoNow(): [string, number] {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date())
      .map((x) => [x.type, x.value]),
  );
  return [`${p.year}-${p.month}-${p.day}`, Number(p.hour)];
}

const g = globalThis as unknown as { __mvDigest?: { timer: ReturnType<typeof setInterval>; sentOn?: string } };

/** Checks once a minute; sends once on each day during the 8 o'clock hour Central. */
export function startDigestTimer() {
  if (g.__mvDigest || process.env.DIGEST_OFF === "1") return;
  const state: { timer: ReturnType<typeof setInterval>; sentOn?: string } = { timer: setInterval(tick, 60_000) };
  state.timer.unref?.();
  g.__mvDigest = state;
  async function tick() {
    const [day, hour] = chicagoNow();
    if (hour !== 8 || state.sentOn === day) return;
    state.sentOn = day;
    try {
      console.log(`[digest] ${day}: ${await sendDigest()}`);
    } catch (e) {
      state.sentOn = undefined; // try again next minute
      console.error("[digest] failed", e);
    }
  }
}

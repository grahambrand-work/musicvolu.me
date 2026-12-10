// The daily review digest (Graham, 2026-12-04): every day at 7:59am Central, one email to
// graham@noteworthy.my with how many edits wait in each review stage and how many went live in
// the last 24 hours or were rejected, plus musicvolu.me user totals by tier. Nothing is sent when every number is 0. Started by src/instrumentation.ts.
import "server-only";
import { db } from "./db";
import { sendMail, siteUrl } from "./mail";
import { roleLabel } from "./roles";

// Duncan gets it too (Graham, Dec 10).
const TO = [...new Set([process.env.DIGEST_TO ?? "graham@noteworthy.my", "duncan@noteworthy.my"])];
const ZONE = "America/Chicago";

type Counts = { needs_review: number; in_review: number; changes_requested: number; final_review: number; published: number; rejected: number;
  users: number; new_users: number; tiers: { label: string; total: number; active: number }[] };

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
  const [r] = await sql<{ n: number }[]>`
    select count(distinct submission_id)::int as n from musicvolume.submission_events
     where to_status = 'rejected' and created_at > now() - interval '24 hours'`;
  const [u] = await sql<{ total: number; fresh: number }[]>`
    select count(*)::int as total, count(*) filter (where created_at > now() - interval '24 hours')::int as fresh
      from musicvolume.members where role <> 'system'`;
  // Active = signed in, used the site (a session renews at most once a day and lasts 60 days, so
  // a renewal in the last 24 hours is a visit), or submitted, reviewed, commented or voted.
  const tiers = await sql<{ role: "contributor" | "editor" | "admin"; tier: number; total: number; active: number }[]>`
    select m.role, case when m.role = 'admin' then 0 else m.tier::int end as tier, count(*)::int as total,
           count(*) filter (where m.last_login_at > now() - interval '24 hours'
             or exists (select 1 from musicvolume.sessions s where s.member_id = m.id and s.expires_at > now() + interval '59 days')
             or exists (select 1 from musicvolume.submission_events e where e.member_id = m.id and e.created_at > now() - interval '24 hours')
             or exists (select 1 from musicvolume.submission_comments k where k.member_id = m.id and k.created_at > now() - interval '24 hours')
             or exists (select 1 from musicvolume.votes v where v.member_id = m.id and v.created_at > now() - interval '24 hours'))::int as active
      from musicvolume.members m where m.role <> 'system'
     group by 1, 2`;
  // The 7 member types (Graham, 2026-12-08), in the order of the role ladder.
  const types = [
    ...[1, 2, 3].map((tier) => ({ role: "contributor" as const, tier })),
    ...[1, 2, 3].map((tier) => ({ role: "editor" as const, tier })),
    { role: "admin" as const, tier: 0 },
  ];
  const all = types.map((t) => {
    const row = tiers.find((x) => x.role === t.role && x.tier === t.tier);
    return { label: roleLabel({ role: t.role, tier: t.tier }), total: row?.total ?? 0, active: row?.active ?? 0 };
  });
  return { ...c, rejected: r.n, users: u.total, new_users: u.fresh, tiers: all };
}

export async function sendDigest() {
  const c = await digestCounts();
  if (!c) return "no database";
  const quiet = [c.needs_review, c.in_review, c.changes_requested, c.final_review, c.published, c.rejected, c.new_users].every((n) => n === 0);
  if (quiet) return "all zero, not sent";
  const lines = [
    `Needs review: ${c.needs_review}`,
    `In review: ${c.in_review}`,
    `Changes requested: ${c.changes_requested}`,
    `Final review: ${c.final_review}`,
    `Published in the last 24 hours: ${c.published}`,
    `Rejected in the last 24 hours: ${c.rejected}`,
    "",
    `Users: ${c.users} (+${c.new_users})`,
    ...c.tiers.map((t) => `${t.label}s: ${t.total} (${t.active} active in the last 24 hours)`),
  ];
  const date = new Intl.DateTimeFormat("en-US", { timeZone: ZONE, weekday: "long", month: "long", day: "numeric", year: "numeric" }).format(new Date());
  await sendMail({
    to: TO,
    subject: `Review digest for ${date}`,
    date,
    heading: "Your daily review digest",
    body: lines.join("\n"),
    button: "Open the review board",
    link: siteUrl("/review"),
    footer: "Sent every day at 7:59am Central. It's skipped on days with no edits waiting, nothing published or rejected, and no new users.",
  });
  return "sent";
}

// Today's date, hour and minute in Central time, e.g. ["2026-12-04", 7, 59].
function chicagoNow(): [string, number, number] {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date())
      .map((x) => [x.type, x.value]),
  );
  return [`${p.year}-${p.month}-${p.day}`, Number(p.hour), Number(p.minute)];
}

const g = globalThis as unknown as { __mvDigest?: { timer: ReturnType<typeof setInterval>; sentOn?: string } };

/** Checks once a minute; sends once a day at 7:59am Central (Graham: a minute before Noteworthy's 8am email,
 *  so they always arrive in the same order). A missed 7:59 check still sends during the 8 o'clock hour. */
export function startDigestTimer() {
  if (g.__mvDigest || process.env.DIGEST_OFF === "1") return;
  const state: { timer: ReturnType<typeof setInterval>; sentOn?: string } = { timer: setInterval(tick, 60_000) };
  state.timer.unref?.();
  g.__mvDigest = state;
  async function tick() {
    const [day, hour, minute] = chicagoNow();
    if (!((hour === 7 && minute === 59) || hour === 8) || state.sentOn === day) return;
    state.sentOn = day;
    try {
      console.log(`[digest] ${day}: ${await sendDigest()}`);
    } catch (e) {
      state.sentOn = undefined; // try again next minute
      console.error("[digest] failed", e);
    }
  }
}

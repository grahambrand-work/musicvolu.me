// The daily review digest (Graham, 2026-12-04): every day at 7:59am Central, one email to
// graham@noteworthy.my with how many edits wait in each review stage and how many went live in
// the last 24 hours or were rejected, plus musicvolu.me user totals by tier. Nothing is sent when every number is 0. Started by src/instrumentation.ts.
// On the 1st of every month a monthly digest too, for the whole month before (sendMonthlyDigest).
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

// The monthly digest (Graham, Dec 12): on the 1st, the same email for the whole month before (Central time).
// Waiting counts are as they are now; published, rejected, new users and active users cover the month.
type MonthCounts = { published: number; rejected: number; users: number; new_users: number; tiers: { label: string; total: number; active: number }[] };

export async function monthCounts(month: string): Promise<MonthCounts | null> {
  const sql = db();
  if (!sql) return null;
  const [b] = await sql<{ since: Date; until: Date }[]>`
    select (date_trunc('month', ${month}::date)::timestamp at time zone ${ZONE}) as since,
           ((date_trunc('month', ${month}::date) + interval '1 month')::timestamp at time zone ${ZONE}) as until`;
  const { since, until } = b;
  const [p] = await sql<{ n: number }[]>`
    select count(*)::int as n from musicvolume.submissions
     where status = 'published' and published_at >= ${since} and published_at < ${until}`;
  const [r] = await sql<{ n: number }[]>`
    select count(distinct submission_id)::int as n from musicvolume.submission_events
     where to_status = 'rejected' and created_at >= ${since} and created_at < ${until}`;
  const [u] = await sql<{ total: number; fresh: number }[]>`
    select count(*) filter (where created_at < ${until})::int as total,
           count(*) filter (where created_at >= ${since} and created_at < ${until})::int as fresh
      from musicvolume.members where role <> 'system'`;
  // Active in the month = last signed in during it, or submitted, reviewed, commented or voted during it.
  const tiers = await sql<{ role: "contributor" | "editor" | "admin"; tier: number; total: number; active: number }[]>`
    select m.role, case when m.role = 'admin' then 0 else m.tier::int end as tier, count(*)::int as total,
           count(*) filter (where (m.last_login_at >= ${since} and m.last_login_at < ${until})
             or exists (select 1 from musicvolume.submission_events e where e.member_id = m.id and e.created_at >= ${since} and e.created_at < ${until})
             or exists (select 1 from musicvolume.submission_comments k where k.member_id = m.id and k.created_at >= ${since} and k.created_at < ${until})
             or exists (select 1 from musicvolume.votes v where v.member_id = m.id and v.created_at >= ${since} and v.created_at < ${until}))::int as active
      from musicvolume.members m where m.role <> 'system' and m.created_at < ${until}
     group by 1, 2`;
  const types = [
    ...[1, 2, 3].map((tier) => ({ role: "contributor" as const, tier })),
    ...[1, 2, 3].map((tier) => ({ role: "editor" as const, tier })),
    { role: "admin" as const, tier: 0 },
  ];
  const all = types.map((t) => {
    const row = tiers.find((x) => x.role === t.role && x.tier === t.tier);
    return { label: roleLabel({ role: t.role, tier: t.tier }), total: row?.total ?? 0, active: row?.active ?? 0 };
  });
  return { published: p.n, rejected: r.n, users: u.total, new_users: u.fresh, tiers: all };
}

/** `month` is the first day of the month it covers, e.g. "2026-11-01". Always sent, even if all zero. */
export async function sendMonthlyDigest(month: string) {
  const [now, m] = await Promise.all([digestCounts(), monthCounts(month)]);
  if (!now || !m) return "no database";
  const name = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(`${month}T12:00:00Z`));
  const lines = [
    `Published in ${name}: ${m.published}`,
    `Rejected in ${name}: ${m.rejected}`,
    "",
    "Waiting now:",
    `Needs review: ${now.needs_review}`,
    `In review: ${now.in_review}`,
    `Changes requested: ${now.changes_requested}`,
    `Final review: ${now.final_review}`,
    "",
    `Users at the end of ${name}: ${m.users} (+${m.new_users})`,
    ...m.tiers.map((t) => `${t.label}s: ${t.total} (${t.active} active in ${name})`),
  ];
  await sendMail({
    to: TO,
    subject: `Monthly review digest for ${name}`,
    date: name,
    heading: "Your monthly review digest",
    body: lines.join("\n"),
    button: "Open the review board",
    link: siteUrl("/review"),
    footer: "Sent on the 1st of every month at 7:59am Central, for the whole month before.",
  });
  return "sent";
}

function lastMonth(day: string): string {
  const [y, mo] = day.split("-").map(Number);
  return mo === 1 ? `${y - 1}-12-01` : `${y}-${String(mo - 1).padStart(2, "0")}-01`;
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

type DigestState = { timer: ReturnType<typeof setInterval>; sentOn?: string; monthOn?: string };
const g = globalThis as unknown as { __mvDigest?: DigestState };

/** Checks once a minute; sends once a day at 7:59am Central (Graham: a minute before Noteworthy's 8am email,
 *  so they always arrive in the same order). A missed 7:59 check still sends during the 8 o'clock hour. */
export function startDigestTimer() {
  if (g.__mvDigest || process.env.DIGEST_OFF === "1") return;
  const state: DigestState = { timer: setInterval(tick, 60_000) };
  state.timer.unref?.();
  g.__mvDigest = state;
  async function tick() {
    const [day, hour, minute] = chicagoNow();
    if (!((hour === 7 && minute === 59) || hour === 8)) return;
    if (day.endsWith("-01") && state.monthOn !== day) {
      state.monthOn = day;
      sendMonthlyDigest(lastMonth(day))
        .then((x) => console.log(`[monthly digest] ${lastMonth(day)}: ${x}`))
        .catch((e) => { state.monthOn = undefined; console.error("[monthly digest] failed", e); });
    }
    if (state.sentOn === day) return;
    state.sentOn = day;
    try {
      console.log(`[digest] ${day}: ${await sendDigest()}`);
    } catch (e) {
      state.sentOn = undefined; // try again next minute
      console.error("[digest] failed", e);
    }
  }
}

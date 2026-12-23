"use server";
// Adding new artists, releases and songs. Each one is saved as a "new" submission straight
// away, so it shows up in search marked "in review" until an editor checks it.
import { CoverError, fetchCover } from "@/lib/coverFetch";
import { redirect } from "next/navigation";
import { checkNew, nameOf, newChanges, tidyNew, type NewArtist, type NewKind, type PickedArtist } from "@/lib/newEntry";
import { findArtists, getSubmission, OutOfEdits, saveSubmission, type ArtistChoice } from "@/lib/submissions";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { lastDecision, reviseBlock } from "@/lib/review";
import { pendingPath, removeFiles } from "@/lib/coverStore";
import { getViewer } from "@/lib/viewer";

const KINDS: NewKind[] = ["artist", "release", "song"];
export type NewResult = { error: string; fields?: Record<string, string> } | undefined;

/** Artist search for the pickers on the new-entry forms. */
export async function findArtistsAction(q: string): Promise<ArtistChoice[]> {
  if (!(await getViewer())) return [];
  try { return await findArtists(q.slice(0, 100)); } catch { return []; }
}

/** The "Add a new artist" pop-up: saves the artist now so it can be picked straight away. */
export async function quickAddArtist(raw: unknown): Promise<{ artist: PickedArtist } | { error: string; fields?: Record<string, string> }> {
  const viewer = await getViewer();
  if (!viewer) return { error: "You've been signed out. Log in again to add music." };
  const v = tidyNew("artist", raw) as NewArtist;
  const fields = checkNew("artist", v, true);
  if (Object.keys(fields).length) return { error: "Fix the highlighted fields first.", fields };
  try {
    const number = await saveSubmission(viewer, {
      kind: "new", entityType: "artist", entityId: null, entityName: v.name,
      changes: newChanges("artist", v), note: null, sources: v.sources || null,
    });
    return { artist: { review: number, name: v.name } };
  } catch (e) {
    if (e instanceof OutOfEdits) return { error: "You've used all your edits for this month. They reset on the 1st." };
    console.error("quickAddArtist", e);
    return { error: "Couldn't add the artist. Try again in a moment." };
  }
}

/** The full new artist / release / song forms. */
export async function submitNew(kind: NewKind, raw: unknown, note: string, final = false): Promise<NewResult> {
  if (!KINDS.includes(kind)) return { error: "Something went wrong. Reload the page and try again." };
  const viewer = await getViewer();
  if (!viewer) return { error: "You've been signed out. Log in again to submit." };
  const v = tidyNew(kind, raw);
  const fields = checkNew(kind, v);
  if (Object.keys(fields).length) return { error: "Fix the highlighted fields first.", fields };

  if ("cover" in v && v.cover) {
    try { await fetchCover(v.cover); } catch (e) {
      return { error: "Fix the highlighted fields first.", fields: { cover: e instanceof CoverError ? e.message : "That link didn't load. Check it opens in your browser." } };
    }
  }
  const by = "artists" in v ? v.artists : [];
  let number: number;
  try {
    number = await saveSubmission(viewer, {
      kind: "new", entityType: kind, entityId: null, entityName: nameOf(kind, v),
      changes: newChanges(kind, v), note: note.trim().slice(0, 4000) || null, sources: v.sources,
      dependsOn: by.find((a) => a.review)?.review ?? null, final,
    });
  } catch (e) {
    if (e instanceof OutOfEdits) return { error: "You've used all your edits for this month. They reset on the 1st." };
    console.error("submitNew", e);
    return { error: "Couldn't save this. Try again in a moment." };
  }
  redirect(`/submission/${number}?sent=1`);
}

/**
 * Change a sent new artist / release / song (Graham, 2026-12-23): the sender while it waits, and
 * editors as for edits (reviseBlock: admins and tier 3 editors at any open stage, final review too).
 * The changes are replaced as a whole; logged as "edited" with the fields that moved.
 */
export async function reviseNew(number: number, raw: unknown, note: string): Promise<NewResult> {
  const viewer = await getViewer();
  if (!viewer) return { error: "You've been signed out. Log in again." };
  const s = await getSubmission(number);
  if (!s || s.kind !== "new") return { error: "That submission no longer exists." };
  const last = await lastDecision(s.id);
  const block = reviseBlock(viewer, s, last && last.id !== viewer.id ? last : null);
  if (block) return { error: block };
  const kind = s.entityType;
  const v = tidyNew(kind, raw);
  // An artist added from the quick pop-up was sent without a source; changing it doesn't ask for one.
  const fields = checkNew(kind, v, kind === "artist" && !s.sources);
  if (Object.keys(fields).length) return { error: "Fix the highlighted fields first.", fields };
  const old = s.changes as Record<string, { to?: unknown }>;
  if ("cover" in v && v.cover && v.cover !== old.cover?.to) {
    try { await fetchCover(v.cover); } catch (e) {
      return { error: "Fix the highlighted fields first.", fields: { cover: e instanceof CoverError ? e.message : "That link didn't load. Check it opens in your browser." } };
    }
  }
  const changes = newChanges(kind, v);
  const moved = [...new Set([...Object.keys(changes), ...Object.keys(old)])]
    .filter((k) => JSON.stringify(old[k]?.to) !== JSON.stringify(changes[k]?.to));
  if (!moved.length && (v.sources || null) === s.sources) return { error: "Nothing has changed." };
  const by = "artists" in v ? v.artists : [];
  const depNumber = by.find((a) => a.review)?.review ?? null;
  const mine = s.author.username === viewer.username;
  const text = note.trim().slice(0, 4000) || null;
  const sql = db()!;
  const ok = await sql.begin(async (tx) => {
    const [row] = await tx<{ status: string; reviewer_id: string | null }[]>`
      select status, reviewer_id from musicvolume.submissions where id = ${s.id} for update`;
    if (!row || row.status !== s.status) return false;
    const to = mine && row.status === "changes_requested" ? (row.reviewer_id ? "in_review" : "needs_review") : row.status;
    const [dep] = depNumber ? await tx<{ id: string }[]>`
      select id from musicvolume.submissions where number = ${depNumber} and kind = 'new' and entity_type = 'artist' and status not in ('rejected', 'withdrawn')` : [];
    await tx`update musicvolume.submissions
                set changes = ${tx.json(changes as never)}, entity_name = ${nameOf(kind, v)}, sources = ${v.sources || null},
                    depends_on = ${dep?.id ?? null}, updated_at = now(),
                    note = case when ${mine} then ${text} else note end, status = ${to}
              where id = ${s.id}`;
    await tx`insert into musicvolume.submission_events (submission_id, member_id, action, detail)
             values (${s.id}, ${viewer.id}, 'edited', ${tx.json({ fields: moved })})`;
    if (to !== row.status) {
      await tx`insert into musicvolume.submission_events (submission_id, member_id, action, from_status, to_status, detail)
               values (${s.id}, ${viewer.id}, 'status', ${row.status}, ${to}, ${tx.json({ move: "updated" })})`;
    }
    if (!mine && text) {
      await tx`insert into musicvolume.submission_comments (submission_id, member_id, body) values (${s.id}, ${viewer.id}, ${text})`;
    }
    return true;
  });
  if (!ok) return { error: "Someone else moved this one already. Reload to see where it is now." };
  const dropped = pendingPath(old.cover?.to);
  if (dropped && old.cover?.to !== changes.cover?.to) {
    await removeFiles([dropped]).catch((e) => console.error("drop upload", (e as Error).message));
  }
  revalidatePath("/review", "layout");
  revalidatePath(`/submission/${number}`);
  redirect(mine ? `/submission/${number}?updated=1` : `/review/${number}?updated=1`);
}

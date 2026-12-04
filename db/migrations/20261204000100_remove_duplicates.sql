-- Removing duplicate pages (Graham, 2026-12-04). On an artist, release or song edit page,
-- anyone can suggest "This page is a duplicate" and link the page it duplicates (the primary).
-- It goes through review like any edit; in final review a tier 3 editor or an admin presses
-- "Delete duplicate", which calls musicvolume.remove_duplicate().
--
-- A removed page is not erased from the database. Instead:
--   * public.catalog_removed holds it, with the primary it was merged into (or no primary, for
--     a deleted artist's release that was deleted with it);
--   * Noteworthy's reviews, logs, ratings, playlist entries, shares and follows move to the
--     primary page (public.catalog_move_user_data);
--   * musicvolu.me sends its address to the primary page and leaves it out of lists;
--   * search on both sites leaves it out (public.search_details, in Noteworthy's migration
--     20261204000400_search_skips_removed_pages.sql, applied after this one);
--   * MusicBrainz: changes the sync finds for a removed page go to the primary page as
--     MusicBrainz review submissions (an editor decides), and new releases, songs and credits
--     MusicBrainz adds for a removed artist are filed under the primary artist.
--
-- A deleted artist's own releases (it is their main artist), by the publisher's choice:
--   * kept (the default): each goes to the review board as a suggestion to move it to the
--     primary artist (changes.moveToArtist). Publishing moves the release and its songs;
--     rejecting deletes the release, since its artist is gone;
--   * not kept: they are deleted (hidden) with the artist, with their songs.
--
-- Apply as the catalog table owner after 20261125000100_band_members. Safe to run twice.

begin;

-- ---------------------------------------------------------------- removed pages
create table if not exists public.catalog_removed (
  id            uuid primary key,              -- the removed artist, release or song
  kind          text not null check (kind in ('artist', 'release', 'song')),
  primary_id    uuid,                          -- the page it duplicated; null = deleted outright
  submission_id uuid references musicvolume.submissions (id) on delete set null,
  removed_by    uuid references musicvolume.members (id),
  removed_at    timestamptz not null default now(),
  check (id <> primary_id)
);
alter table public.catalog_removed alter column primary_id drop not null;
create index if not exists catalog_removed_primary_idx on public.catalog_removed (primary_id);
alter table public.catalog_removed enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where tablename = 'catalog_removed' and policyname = 'Catalog is public') then
    create policy "Catalog is public" on public.catalog_removed for select using (true);
  end if;
end $$;
grant select on public.catalog_removed to anon, authenticated;

-- ---------------------------------------------------------------- Noteworthy data follows the page
-- Everything people did on Noteworthy with the removed page moves to the primary: logs and
-- reviews (with their likes and comments, which hang off the log), ratings / listened / liked /
-- listen later, playlist entries, shares, and artist follows. Where someone has both pages, their
-- two user_items rows (and follows) become one: listened, liked and listen later if either was,
-- and the primary's rating unless only the duplicate had one.
create or replace function public.catalog_move_user_data(p_kind text, p_from uuid, p_to uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_kind = 'artist' then
    insert into public.artist_follows (user_id, artist_id, created_at, position)
    select f.user_id, p_to, f.created_at, f.position from public.artist_follows f where f.artist_id = p_from
    on conflict (user_id, artist_id) do nothing;
    delete from public.artist_follows where artist_id = p_from;
  elsif p_kind = 'release' then
    update public.user_items p
       set listened = p.listened or d.listened, liked = p.liked or d.liked,
           listen_later = p.listen_later or d.listen_later, rating = coalesce(p.rating, d.rating), updated_at = now()
      from public.user_items d
     where d.album_id = p_from and p.album_id = p_to and p.user_id = d.user_id;
    delete from public.user_items d
     where d.album_id = p_from and exists (select 1 from public.user_items p where p.album_id = p_to and p.user_id = d.user_id);
    update public.user_items set album_id = p_to where album_id = p_from;
    update public.logs set album_id = p_to where album_id = p_from;
    update public.playlist_items set album_id = p_to where album_id = p_from;
    update public.shares set album_id = p_to where album_id = p_from;
  elsif p_kind = 'song' then
    update public.user_items p
       set listened = p.listened or d.listened, liked = p.liked or d.liked,
           listen_later = p.listen_later or d.listen_later, rating = coalesce(p.rating, d.rating), updated_at = now()
      from public.user_items d
     where d.song_id = p_from and p.song_id = p_to and p.user_id = d.user_id;
    delete from public.user_items d
     where d.song_id = p_from and exists (select 1 from public.user_items p where p.song_id = p_to and p.user_id = d.user_id);
    update public.user_items set song_id = p_to where song_id = p_from;
    -- The version heard (a track of the old song) doesn't belong to the new song.
    update public.logs set song_id = p_to, version_id = null where song_id = p_from;
    update public.playlist_items set song_id = p_to where song_id = p_from;
    update public.shares set song_id = p_to where song_id = p_from;
  end if;
end $$;

-- ---------------------------------------------------------------- MusicBrainz goes to the primary
-- New or moved releases, songs and credits for a removed artist are filed under the primary.
-- (The sync adds credits with "on conflict do nothing", so a credit the primary already has is
-- simply skipped.)
create or replace function public.catalog_to_primary_artist() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.artist_id is not null then
    new.artist_id := coalesce((select r.primary_id from public.catalog_removed r where r.id = new.artist_id and r.kind = 'artist'), new.artist_id);
  end if;
  return new;
end $$;

drop trigger if exists catalog_to_primary_artist on public.releases;
create trigger catalog_to_primary_artist before insert or update of artist_id on public.releases
  for each row execute function public.catalog_to_primary_artist();
drop trigger if exists catalog_to_primary_artist on public.songs;
create trigger catalog_to_primary_artist before insert or update of artist_id on public.songs
  for each row execute function public.catalog_to_primary_artist();
drop trigger if exists catalog_to_primary_artist on public.artist_credits;
create trigger catalog_to_primary_artist before insert on public.artist_credits
  for each row execute function public.catalog_to_primary_artist();

-- Field changes the sync finds for a removed page become changes for the primary, sent to review
-- (conflict = true) rather than written straight onto it: record_mb_changes() then opens or
-- updates a MusicBrainz submission on the primary page. Pages deleted outright (no primary)
-- are left as they are.
create or replace function musicvolume.mb_changes_to_primary() returns trigger
language plpgsql security definer set search_path = '' as $$
declare p uuid;
begin
  select r.primary_id into p from public.catalog_removed r where r.id = new.entity_id and r.kind = new.entity;
  if p is not null then
    new.entity_id := p;
    new.conflict := true;
  end if;
  return new;
end $$;

drop trigger if exists mb_changes_to_primary on musicvolume.mb_changes;
create trigger mb_changes_to_primary before insert on musicvolume.mb_changes
  for each row execute function musicvolume.mb_changes_to_primary();

-- ---------------------------------------------------------------- shared checks
create or replace function musicvolume.publisher_check(p_member uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from musicvolume.members m where m.id = p_member and (m.role = 'admin' or (m.role = 'editor' and m.tier = 3))) then
    raise exception using errcode = 'P0001', message = 'Only a tier 3 editor or an admin can do that.';
  end if;
end $$;

-- A release (and the songs only it has) deleted outright, with no primary.
create or replace function musicvolume.drop_release(p_release uuid, p_submission uuid, p_member uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.catalog_removed (id, kind, primary_id, submission_id, removed_by)
  values (p_release, 'release', null, p_submission, p_member) on conflict (id) do nothing;
  insert into public.catalog_removed (id, kind, primary_id, submission_id, removed_by)
  select distinct t.song_id, 'song', null::uuid, p_submission, p_member
    from public.tracks t
   where t.release_id = p_release
     and not exists (select 1 from public.tracks o where o.song_id = t.song_id
                       and not exists (select 1 from public.catalog_removed r where r.id = o.release_id))
  on conflict (id) do nothing;
  delete from public.search_popular sp using public.catalog_removed r
   where r.id = sp.item_id and r.submission_id = p_submission;
end $$;

-- ---------------------------------------------------------------- "Delete duplicate"
create or replace function musicvolume.remove_duplicate(p_number bigint, p_member uuid, p_keep_releases boolean default true) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s musicvolume.submissions;
  pid uuid;
  tbl text;
  found uuid;
  slug text;
  dup jsonb;
  prim jsonb;
  rel record;
  sid uuid;
  n_sent int := 0;
  n_dropped int := 0;
begin
  perform musicvolume.publisher_check(p_member);
  select * into s from musicvolume.submissions where number = p_number for update;
  if s.id is null then raise exception using errcode = 'P0001', message = 'That submission no longer exists.'; end if;
  if s.status <> 'final_review' then raise exception using errcode = 'P0001', message = 'Only submissions in final review can be deleted.'; end if;
  pid := nullif(s.changes->'duplicateOf'->'to'->>'id', '')::uuid;
  if s.kind <> 'edit' or pid is null then
    raise exception using errcode = 'P0001', message = 'This submission isn''t a duplicate removal.';
  end if;
  tbl := s.entity_type || 's';

  -- If the primary was itself removed since, use the page it went to.
  pid := coalesce((select r.primary_id from public.catalog_removed r where r.id = pid), pid);
  if pid = s.entity_id then
    raise exception using errcode = 'P0001', message = 'The page this links to was merged into this one, so this one can''t be removed. Reject it.';
  end if;
  if exists (select 1 from public.catalog_removed r where r.id = s.entity_id) then
    raise exception using errcode = 'P0001', message = 'This page was already removed.';
  end if;
  execute format('select id from public.%I where id = $1 for update', tbl) into found using s.entity_id;
  if found is null then raise exception using errcode = 'P0001', message = 'The duplicate page no longer exists.'; end if;
  execute format('select id from public.%I where id = $1', tbl) into found using pid;
  if found is null then raise exception using errcode = 'P0001', message = 'The primary page no longer exists.'; end if;

  insert into public.catalog_removed (id, kind, primary_id, submission_id, removed_by)
  values (s.entity_id, s.entity_type, pid, s.id, p_member);
  -- Pages merged into this one earlier now go straight to the primary.
  update public.catalog_removed set primary_id = pid where primary_id = s.entity_id;
  -- Out of search straight away (search_details also skips it after each popularity refresh).
  delete from public.search_popular where kind = s.entity_type and item_id = s.entity_id;
  perform public.catalog_move_user_data(s.entity_type, s.entity_id, pid);

  if s.entity_type = 'artist' then
    update public.artists set featured = false where id = s.entity_id;
    select jsonb_build_object('id', a.id, 'slug', a.slug, 'name', a.name) into dup from public.artists a where a.id = s.entity_id;
    select jsonb_build_object('id', a.id, 'slug', a.slug, 'name', a.name) into prim from public.artists a where a.id = pid;

    -- Its own releases: to review as "move to the primary artist", or deleted with it.
    for rel in select r.id, r.title from public.releases r
                where r.artist_id = s.entity_id
                  and not exists (select 1 from public.catalog_removed x where x.id = r.id)
                order by r.year nulls last, r.title loop
      if p_keep_releases then
        insert into musicvolume.submissions (member_id, kind, entity_type, entity_id, entity_name, changes, note, status)
        values (p_member, 'edit', 'release', rel.id, rel.title,
                jsonb_build_object('moveToArtist', jsonb_build_object('from', dup, 'to', prim)),
                format('%s was deleted as a duplicate of %s (#%s). Publish to move this release and its songs to %s; reject to delete it.',
                       dup->>'name', prim->>'name', s.number, prim->>'name'), 'needs_review')
        returning id into sid;
        insert into musicvolume.submission_events (submission_id, member_id, action, to_status, detail)
        values (sid, p_member, 'submitted', 'needs_review', jsonb_build_object('source', 'remove_duplicate', 'from', s.id));
        n_sent := n_sent + 1;
      else
        perform musicvolume.drop_release(rel.id, s.id, p_member);
        n_dropped := n_dropped + 1;
      end if;
    end loop;

    -- Songs on none of its releases (nothing to review them with) and videos go to the primary.
    update public.songs so set artist_id = pid
     where so.artist_id = s.entity_id
       and not exists (select 1 from public.tracks t join public.releases r on r.id = t.release_id
                        where t.song_id = so.id and r.artist_id = s.entity_id);
    update public.videos set artist_id = pid where artist_id = s.entity_id;
    -- Credits on other artists' releases and songs, and band memberships, go to the primary.
    -- Credits on its own releases and songs stay until those are moved (or deleted).
    update public.artist_credits c set artist_id = pid
     where c.artist_id = s.entity_id
       and not exists (select 1 from public.releases r where r.id = c.release_id and r.artist_id = s.entity_id)
       and not exists (select 1 from public.songs so where so.id = c.song_id and so.artist_id = s.entity_id)
       and not exists (select 1 from public.artist_credits x
                        where x.artist_id = pid
                          and (x.release_id = c.release_id or x.track_id = c.track_id or x.song_id = c.song_id or x.video_id = c.video_id));
    update public.artist_members set member_artist_id = pid where member_artist_id = s.entity_id;
  end if;

  update musicvolume.submissions set status = 'published', published_at = now(), updated_at = now() where id = s.id;
  insert into musicvolume.submission_events (submission_id, member_id, action, from_status, to_status, detail)
  values (s.id, p_member, 'status', 'final_review', 'published',
          jsonb_build_object('move', 'remove_duplicate', 'primary', pid, 'releases_sent', n_sent, 'releases_deleted', n_dropped));
  execute format('select slug from public.%I where id = $1', tbl) into slug using pid;
  return jsonb_build_object('type', s.entity_type, 'id', pid, 'slug', slug, 'sent', n_sent, 'deleted', n_dropped);
end $$;

-- ---------------------------------------------------------------- a deleted artist's release
-- Publishing "move to the primary artist": the release, its main credit and its songs (the
-- deleted artist's own) move to the primary artist.
create or replace function musicvolume.move_release(p_number bigint, p_member uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s musicvolume.submissions;
  old uuid;
  pid uuid;
  slug text;
begin
  perform musicvolume.publisher_check(p_member);
  select * into s from musicvolume.submissions where number = p_number for update;
  if s.id is null then raise exception using errcode = 'P0001', message = 'That submission no longer exists.'; end if;
  if s.status <> 'final_review' then raise exception using errcode = 'P0001', message = 'Only submissions in final review can be published.'; end if;
  old := nullif(s.changes->'moveToArtist'->'from'->>'id', '')::uuid;
  pid := nullif(s.changes->'moveToArtist'->'to'->>'id', '')::uuid;
  if s.entity_type <> 'release' or old is null or pid is null then
    raise exception using errcode = 'P0001', message = 'This submission isn''t a release move.';
  end if;
  pid := coalesce((select r.primary_id from public.catalog_removed r where r.id = pid), pid);
  if exists (select 1 from public.catalog_removed r where r.id = s.entity_id) then
    raise exception using errcode = 'P0001', message = 'This release was removed already. Reject this.';
  end if;

  update public.releases set artist_id = pid, updated_at = now() where id = s.entity_id;
  update public.songs so set artist_id = pid
   where so.artist_id = old and so.id in (select t.song_id from public.tracks t where t.release_id = s.entity_id);
  update public.artist_credits c set artist_id = pid
   where c.artist_id = old
     and (c.release_id = s.entity_id
          or c.song_id in (select t.song_id from public.tracks t where t.release_id = s.entity_id)
          or c.track_id in (select t.id from public.tracks t where t.release_id = s.entity_id))
     and not exists (select 1 from public.artist_credits x
                      where x.artist_id = pid
                        and (x.release_id = c.release_id or x.track_id = c.track_id or x.song_id = c.song_id));
  delete from public.artist_credits c
   where c.artist_id = old
     and (c.release_id = s.entity_id
          or c.song_id in (select t.song_id from public.tracks t where t.release_id = s.entity_id)
          or c.track_id in (select t.id from public.tracks t where t.release_id = s.entity_id));

  update musicvolume.submissions set status = 'published', published_at = now(), updated_at = now() where id = s.id;
  insert into musicvolume.submission_events (submission_id, member_id, action, from_status, to_status, detail)
  values (s.id, p_member, 'status', 'final_review', 'published', jsonb_build_object('move', 'move_release', 'artist', pid));
  select r.slug into slug from public.releases r where r.id = s.entity_id;
  return jsonb_build_object('type', 'release', 'id', s.entity_id, 'slug', slug);
end $$;

-- Rejecting "move to the primary artist" deletes the release (its artist is gone). Called by the
-- site right after the rejection is saved.
create or replace function musicvolume.reject_moved_release(p_number bigint, p_member uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare s musicvolume.submissions;
begin
  if not exists (select 1 from musicvolume.members m where m.id = p_member and (m.role = 'admin' or (m.role = 'editor' and m.tier >= 2))) then
    raise exception using errcode = 'P0001', message = 'Only a tier 2 or 3 editor or an admin can reject.';
  end if;
  select * into s from musicvolume.submissions where number = p_number;
  if s.id is null or s.status <> 'rejected' or s.entity_type <> 'release' or not (s.changes ? 'moveToArtist') then return; end if;
  perform musicvolume.drop_release(s.entity_id, s.id, p_member);
end $$;

revoke execute on function musicvolume.remove_duplicate(bigint, uuid, boolean), musicvolume.move_release(bigint, uuid),
                           musicvolume.reject_moved_release(bigint, uuid), musicvolume.drop_release(uuid, uuid, uuid),
                           musicvolume.publisher_check(uuid) from public;
revoke execute on function public.catalog_to_primary_artist(), musicvolume.mb_changes_to_primary(),
                           public.catalog_move_user_data(text, uuid, uuid) from public;
revoke execute on function public.catalog_move_user_data(text, uuid, uuid) from anon, authenticated;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'musicvolume_app') then
    execute 'grant select on public.catalog_removed to musicvolume_app';
    execute 'grant execute on function musicvolume.remove_duplicate(bigint, uuid, boolean) to musicvolume_app';
    execute 'grant execute on function musicvolume.move_release(bigint, uuid) to musicvolume_app';
    execute 'grant execute on function musicvolume.reject_moved_release(bigint, uuid) to musicvolume_app';
  end if;
end $$;

commit;

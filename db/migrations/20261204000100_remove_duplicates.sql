-- Removing duplicate pages (Graham, 2026-12-04). On an artist, release or song edit page,
-- anyone can suggest "This page is a duplicate" and link the page it duplicates (the primary).
-- It goes through review like any edit; in final review a tier 3 editor or an admin presses
-- "Delete duplicate", which calls musicvolume.remove_duplicate().
--
-- A removed page is not deleted from the database (reviews, logs and links that point at it on
-- Noteworthy keep working). Instead:
--   * public.catalog_removed holds it, with the primary it was merged into;
--   * musicvolu.me sends its address to the primary page and leaves it out of lists;
--   * search on both sites leaves it out (public.search_details, in Noteworthy's migration
--     20261204000300_search_skips_removed_pages.sql, applied after this one);
--   * MusicBrainz: changes the sync finds for a removed page go to the primary page as
--     MusicBrainz review submissions (an editor decides), and new releases, songs and credits
--     MusicBrainz adds for a removed artist are filed under the primary artist.
--
-- Apply as the catalog table owner after 20261125000100_band_members. Safe to run twice.

begin;

-- ---------------------------------------------------------------- removed pages
create table if not exists public.catalog_removed (
  id            uuid primary key,              -- the removed artist, release or song
  kind          text not null check (kind in ('artist', 'release', 'song')),
  primary_id    uuid not null,                 -- the page it duplicated (never itself removed)
  submission_id uuid references musicvolume.submissions (id) on delete set null,
  removed_by    uuid references musicvolume.members (id),
  removed_at    timestamptz not null default now(),
  check (id <> primary_id)
);
create index if not exists catalog_removed_primary_idx on public.catalog_removed (primary_id);
alter table public.catalog_removed enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where tablename = 'catalog_removed' and policyname = 'Catalog is public') then
    create policy "Catalog is public" on public.catalog_removed for select using (true);
  end if;
end $$;
grant select on public.catalog_removed to anon, authenticated;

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
-- updates a MusicBrainz submission on the primary page.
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

-- ---------------------------------------------------------------- "Delete duplicate"
create or replace function musicvolume.remove_duplicate(p_number bigint, p_member uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s musicvolume.submissions;
  m musicvolume.members;
  pid uuid;
  tbl text;
  found uuid;
  slug text;
begin
  select * into m from musicvolume.members where id = p_member;
  if m.id is null or not (m.role = 'admin' or (m.role = 'editor' and m.tier = 3)) then
    raise exception using errcode = 'P0001', message = 'Only a tier 3 editor or an admin can delete a duplicate.';
  end if;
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
  if s.entity_type = 'artist' then
    update public.artists set featured = false where id = s.entity_id;
    -- Its releases, songs and videos move to the primary artist (Graham, 2026-12-04), so nothing
    -- is left without an artist page. Any that duplicate the primary's own can then be removed.
    update public.releases set artist_id = pid where artist_id = s.entity_id;
    update public.songs set artist_id = pid where artist_id = s.entity_id;
    update public.videos set artist_id = pid where artist_id = s.entity_id;
    update public.artist_credits c set artist_id = pid
     where c.artist_id = s.entity_id
       and not exists (select 1 from public.artist_credits x
                        where x.artist_id = pid
                          and (x.release_id = c.release_id or x.track_id = c.track_id or x.song_id = c.song_id or x.video_id = c.video_id));
    delete from public.artist_credits where artist_id = s.entity_id;
    -- Bands that list it as a member now link the primary.
    update public.artist_members set member_artist_id = pid where member_artist_id = s.entity_id;
  end if;

  update musicvolume.submissions set status = 'published', published_at = now(), updated_at = now() where id = s.id;
  insert into musicvolume.submission_events (submission_id, member_id, action, from_status, to_status, detail)
  values (s.id, p_member, 'status', 'final_review', 'published', jsonb_build_object('move', 'remove_duplicate', 'primary', pid));
  execute format('select slug from public.%I where id = $1', tbl) into slug using pid;
  return jsonb_build_object('type', s.entity_type, 'id', pid, 'slug', slug);
end $$;

revoke execute on function musicvolume.remove_duplicate(bigint, uuid) from public;
revoke execute on function public.catalog_to_primary_artist(), musicvolume.mb_changes_to_primary() from public;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'musicvolume_app') then
    execute 'grant select on public.catalog_removed to musicvolume_app';
    execute 'grant execute on function musicvolume.remove_duplicate(bigint, uuid) to musicvolume_app';
  end if;
end $$;

commit;

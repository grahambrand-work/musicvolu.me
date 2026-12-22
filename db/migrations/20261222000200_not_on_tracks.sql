-- "Not on" from a release to its tracks (Graham, 2026-12-22): when a release is ticked "Not on
-- Spotify" (Apple Music, Tidal), every song on its tracklist gets the same tick. Only adds: unticking
-- a release leaves its songs as they are (a song can also be on another release that is on Spotify).
-- A trigger, so publish() (edits and new releases) needs no change. The songs' updated_at moves, so
-- Noteworthy rebuilds their kept pages, and 'not_on' joins their edited_fields.
--
-- Apply as the catalog table owner after 20261222000100_not_on. Safe to run twice.

begin;

create or replace function musicvolume.not_on_to_tracks() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  added text[];
begin
  added := array(select x from unnest(new.not_on) x where x <> all (coalesce(old.not_on, '{}')));
  if cardinality(added) = 0 then return new; end if;
  update public.songs s
     set not_on = array(select k from unnest(array['spotify', 'apple_music', 'tidal']) with ordinality u(k, o)
                        where k = any (s.not_on || added) order by o),
         edited_fields = array(select distinct unnest(s.edited_fields || array['not_on'])),
         updated_at = now()
   where s.id in (select t.song_id from public.tracks t where t.release_id = new.id and t.song_id is not null)
     and not (s.not_on @> added);
  return new;
end $$;

drop trigger if exists not_on_to_tracks on public.releases;
create trigger not_on_to_tracks after update of not_on on public.releases
  for each row when (new.not_on is distinct from old.not_on)
  execute function musicvolume.not_on_to_tracks();

-- Releases ticked before this trigger existed: give their tracks the same ticks once.
update public.songs s
   set not_on = array(select k from unnest(array['spotify', 'apple_music', 'tidal']) with ordinality u(k, o)
                      where k = any (s.not_on || r.not_on) order by o),
       edited_fields = array(select distinct unnest(s.edited_fields || array['not_on'])),
       updated_at = now()
  from public.tracks t join public.releases r on r.id = t.release_id
 where t.song_id = s.id and r.not_on <> '{}' and not (s.not_on @> r.not_on);

commit;

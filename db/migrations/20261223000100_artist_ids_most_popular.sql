-- Same-name artists (Graham, 2026-12-23): publishing "Young Thug" as an Artist failed with "More than
-- one artist is called …", and the edit form can't say which one (it stores names). Now the most
-- popular artist with that exact name wins (search score, then most credits), the same rule search
-- uses. A name written as "Name (note)" picks the artist with that disambiguation note.
--
-- Apply as the catalog table owner after 20261222000200_not_on_tracks. Safe to run twice.

begin;

create or replace function musicvolume.artist_ids(p_names text[]) returns uuid[]
language plpgsql set search_path = '' as $$
declare
  nm text; hit uuid; out uuid[] := '{}';
begin
  foreach nm in array p_names loop
    -- "Nirvana (UK 1960s band)": the name plus its disambiguation note.
    select a.id into hit from public.artists a
     where lower(a.name || ' (' || a.disambiguation || ')') = lower(nm)
       and not exists (select 1 from public.catalog_removed r where r.id = a.id)
     limit 1;
    if hit is null then
      select a.id into hit from public.artists a
       where lower(a.name) = lower(nm)
         and not exists (select 1 from public.catalog_removed r where r.id = a.id)
       order by (select max(p.popularity) from public.search_popular p where p.kind = 'artist' and p.item_id = a.id) desc nulls last,
                (select count(*) from public.artist_credits c where c.artist_id = a.id) desc,
                a.id
       limit 1;
    end if;
    if hit is null then raise exception using errcode = 'P0001', message = format('No artist called "%s" in the catalog. Fix the name, or add the artist first.', nm); end if;
    out := out || hit;
  end loop;
  return out;
end $$;

commit;

-- League scoring: LOOK at the drafts that hit an error. Read-only (it changes nothing). Shows ids, counts and the error text, no names.

select s.draft_id,
       s.note as error,
       d.theme,
       d.created_at,
       (select count(*) from public.draft_picks pk where pk.draft_id = d.id)                       as picks,
       (select count(distinct pk.player_name) from public.draft_picks pk where pk.draft_id = d.id) as players_in_picks,
       (select count(*) from public.draft_participants dp where dp.draft_id = d.id)                as participant_rows,
       (select count(*) from public.draft_votes v where v.draft_id = d.id)                         as votes,
       coalesce(array_length(d.categories, 1), 0)                                                  as category_slots,
       d.voting_ends_at is not null                                                                as has_voting_end,
       d.allow_public_voting
from public.draft_stamp_status s
join public.drafts d on d.id = s.draft_id
where s.note like 'error:%'
order by d.created_at;

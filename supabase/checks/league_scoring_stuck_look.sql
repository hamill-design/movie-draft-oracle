-- League scoring: LOOK at the picks that are keeping league drafts from counting. Read-only (it changes nothing).
-- Shows film titles (public information), ids and which ratings are missing. No player names, no emails.

select s.draft_id,
       d.created_at::date            as draft_date,
       pk.pick_order,
       pk.movie_title,
       pk.movie_year,
       pk.pick_source,
       pk.calculated_score,
       (pk.movie_budget is not null)     as has_budget,
       (pk.movie_revenue is not null)    as has_revenue,
       (pk.rt_critics_score is not null) as has_rt,
       (pk.metacritic_score is not null) as has_metacritic,
       (pk.imdb_rating is not null)      as has_imdb,
       coalesce(t.tries, 0)              as times_the_job_tried,
       s.next_check_at::date             as next_look
from public.draft_stamp_status s
join public.league_drafts ld on ld.draft_id = s.draft_id
join public.drafts d         on d.id = s.draft_id
join public.draft_picks pk   on pk.draft_id = s.draft_id
left join public.pick_score_retries t on t.movie_id = pk.movie_id
where s.state = 'waiting_scores'
  and coalesce(public._page_pick_score(pk.movie_budget, pk.movie_revenue, pk.rt_critics_score,
                                       pk.metacritic_score, pk.imdb_rating, pk.oscar_status), 0) = 0
order by d.created_at, s.draft_id, pk.pick_order;

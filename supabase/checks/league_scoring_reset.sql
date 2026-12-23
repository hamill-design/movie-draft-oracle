-- League scoring: EMPTY the new results tables so the backfill can be run again from the start, in order.
-- It touches ONLY the four tables the scoring migration made for its own results (nothing a player or a league can see yet,
-- and nothing from drafts, picks, leagues or profiles). Use it after fixing something that stopped some drafts from being stamped:
-- a draft's par is built from the drafts before it, so a draft that was skipped would leave a hole in every later par.
-- Then run league_scoring_2_backfill.sql again until due_now and not_yet_listed are 0.

delete from public.draft_player_results;
delete from public.draft_category_pars;
delete from public.pick_results;
delete from public.draft_stamp_status;

select (select count(*) from public.pick_results)         as pick_results_left,
       (select count(*) from public.draft_category_pars)  as category_pars_left,
       (select count(*) from public.draft_player_results) as player_results_left,
       (select count(*) from public.draft_stamp_status)   as work_list_left;

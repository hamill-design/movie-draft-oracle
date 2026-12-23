-- League scoring, Phase 1: CHECK AFTER the migration and after the backfill. Read-only (it changes nothing).
-- Paste this whole file into the Supabase SQL Editor and run it. It shows numbers only (no names, no emails).
-- Each line says what number is wanted. Lines marked "want" are pass/fail; the others are for reading by eye.

select "check", value from (

  -- 1. Everything is there --------------------------------------------------------------------------------------------
  select '01 new tables (want 5)' as "check",
         (select count(*) from information_schema.tables
           where table_schema = 'public'
             and table_name in ('pick_results','draft_category_pars','draft_player_results','draft_stamp_status','pick_score_retries'))::text as value
  union all
  select '02 new league views (want 3)',
         (select count(*) from information_schema.views
           where table_schema = 'public'
             and table_name in ('league_draft_results','league_par_standings','league_season_par_standings'))::text
  union all
  select '03 new functions (want 7)',
         (select count(distinct p.proname) from pg_proc p join pg_namespace s on s.oid = p.pronamespace
           where s.nspname = 'public'
             and p.proname in ('_par_const','_page_pick_score','_pool_key','_draft_player_account',
                               'stamp_draft_results','stamp_pending_draft_results','referee_list_unscored_picks'))::text
  union all
  select '04 two-minute job (want 1)',
         case when to_regclass('cron.job') is null then 'no pg_cron here'
              else (xpath('/row/c/text()', query_to_xml(
                     'select count(*) as c from cron.job where jobname = ''league-results-stamp''', false, true, '')))[1]::text
         end
  union all
  select '05 old league views still there (want 2)',
         (select count(*) from information_schema.views
           where table_schema = 'public' and table_name in ('league_standings','league_season_standings'))::text

  -- 2. The doors are shut ----------------------------------------------------------------------------------------------
  union all
  select '10 web logins that can read the new tables (want 0)',
         (select count(*) from unnest(array['pick_results','draft_category_pars','draft_player_results','draft_stamp_status','pick_score_retries']) t,
                               unnest(array['anon','authenticated']) r
           where has_table_privilege(r, 'public.' || t, 'select'))::text
  union all
  select '11 web logins that can run the stamping functions (want 0)',
         (select count(*) from unnest(array['public.stamp_draft_results(uuid)','public.stamp_pending_draft_results(integer)',
                                            'public.referee_list_unscored_picks(integer)','public._draft_player_account(uuid,text)']) f,
                               unnest(array['anon','authenticated']) r
           where has_function_privilege(r, f, 'execute'))::text

  -- 3. How far the backfill got ---------------------------------------------------------------------------------------
  union all
  select '20 finished drafts on the site', (select count(*) from public.drafts where coalesce(is_complete, false))::text
  union all
  select '21 where each draft stands (counted = done)',
         coalesce((select string_agg(state || ' ' || n, ', ' order by state)
                   from (select state, count(*) as n from public.draft_stamp_status group by state) x), 'nothing yet: run the backfill')
  union all
  select '22 drafts that hit an error (want 0)',
         (select count(*) from public.draft_stamp_status where note like 'error:%')::text
  union all
  select '23 recorded picks / with a par',
         (select count(*) || ' / ' || count(par) from public.pick_results)::text
  union all
  select '24 recorded picks that have an account behind them, %',
         coalesce((select round(100.0 * count(user_id) / nullif(count(*), 0), 1)::text from public.pick_results), '-')
  union all
  select '25 league drafts still waiting a week after their last pick (want 0)',
         (select count(*)
            from public.draft_stamp_status s
            join public.league_drafts ld on ld.draft_id = s.draft_id
           where s.state = 'waiting_scores'
             and (select max(pk.created_at) from public.draft_picks pk where pk.draft_id = s.draft_id) < now() - interval '8 days')::text
  union all
  select '26 results rows / drafts counted',
         (select count(*) || ' / ' || count(distinct draft_id) from public.draft_player_results)::text

  -- 4. The replay against the browser back-test (plan 14.2) -------------------------------------------------------------
  --    Same measure: for every draft after the first 150, how far each pick landed from its par (root-mean-square).
  --    The browser test said about 11.42 over 306 drafts / 2,816 picks. Within about 0.2 is right (the data has moved on a bit).
  union all
  select '30 typical miss after the first 150 drafts (back-test 11.42)',
         coalesce((select round(sqrt(avg(pr.excess * pr.excess)), 2)::text || ' over ' || count(*) || ' picks, '
                          || count(distinct pr.draft_id) || ' drafts'
                   from public.pick_results pr
                   join (select draft_id, row_number() over (order by draft_created_at, draft_id) as n
                           from (select distinct draft_id, draft_created_at from public.pick_results) z) r on r.draft_id = pr.draft_id
                  where r.n > 150 and pr.par is not null), '-')
  union all
  select '31 average of (pick minus par) over those picks (want near 0)',
         coalesce((select round(avg(pr.excess), 2)::text
                   from public.pick_results pr
                   join (select draft_id, row_number() over (order by draft_created_at, draft_id) as n
                           from (select distinct draft_id, draft_created_at from public.pick_results) z) r on r.draft_id = pr.draft_id
                  where r.n > 150 and pr.par is not null), '-')

  -- 5. One real draft read by eye: the five-player Matt Damon draft of 2026-12-08 -----------------------------------------
  --    Earlier work gave a par of about 77.45 and final scores 82.19, 80.94, 79.66, 75.75, 68.47.
  union all
  select '40 that draft: par for each category',
         coalesce((select string_agg(category || ' ' || round(par, 2), ',  ' order by category)
                   from public.draft_category_pars where draft_id = 'fc439b56-ed7e-4b7f-ba52-07af3c40f524'), 'not stamped yet')
  union all
  select '41 that draft: draft par (want about 77.45)',
         coalesce((select round(max(draft_par), 2)::text from public.draft_player_results
                   where draft_id = 'fc439b56-ed7e-4b7f-ba52-07af3c40f524'), 'not counted yet')
  union all
  select '42 that draft: place, final score / draft number',
         coalesce((select string_agg(finish || ': ' || round(final_score, 2) || ' / ' || round(draft_number, 2), ',  ' order by finish, final_score desc)
                   from public.draft_player_results where draft_id = 'fc439b56-ed7e-4b7f-ba52-07af3c40f524'), 'not counted yet')

) q
order by "check";

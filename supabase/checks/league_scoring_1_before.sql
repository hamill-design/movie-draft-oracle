-- League scoring, Phase 1: CHECK BEFORE pasting the migration. Read-only (it changes nothing).
-- Paste this whole file into the Supabase SQL Editor and run it.
-- Good result: ONE row that says ALL CLEAR. Anything else lists what is missing; do not paste the migration until it is sorted.

with needed(tbl, col) as (values
  ('drafts','id'), ('drafts','user_id'), ('drafts','theme'), ('drafts','option'), ('drafts','categories'),
  ('drafts','is_complete'), ('drafts','created_at'), ('drafts','voting_ends_at'), ('drafts','allow_public_voting'),
  ('draft_picks','id'), ('draft_picks','draft_id'), ('draft_picks','player_name'), ('draft_picks','movie_id'),
  ('draft_picks','movie_title'), ('draft_picks','movie_year'), ('draft_picks','category'), ('draft_picks','pick_source'),
  ('draft_picks','calculated_score'), ('draft_picks','created_at'), ('draft_picks','movie_budget'),
  ('draft_picks','movie_revenue'), ('draft_picks','rt_critics_score'), ('draft_picks','metacritic_score'),
  ('draft_picks','imdb_rating'), ('draft_picks','oscar_status'),
  ('draft_participants','draft_id'), ('draft_participants','participant_name'), ('draft_participants','user_id'),
  ('draft_participants','is_ai'),
  ('draft_votes','draft_id'), ('draft_votes','voted_participant_id'), ('draft_votes','voted_player_name'),
  ('league_drafts','id'), ('league_drafts','league_id'), ('league_drafts','draft_id'), ('league_drafts','scheduled_at'),
  ('league_members','league_id'), ('league_members','user_id'),
  ('leagues','id'), ('leagues','visibility'),
  ('profiles','id'), ('profiles','name'), ('profiles','public_name'), ('profiles','avatar_url')
),
problems as (
  -- a column the migration reads is not there
  select n.tbl || '.' || n.col as thing, 'MISSING column' as result
  from needed n
  left join information_schema.columns c
    on c.table_schema = 'public' and c.table_name = n.tbl and c.column_name = n.col
  where c.column_name is null

  union all
  -- a column is there but not the kind the migration expects
  select e.tbl || '.' || e.col, 'WRONG KIND: it is ' || c.data_type
  from (values ('drafts','id','uuid'), ('draft_picks','id','uuid'), ('draft_picks','draft_id','uuid'),
               ('draft_picks','movie_id','integer'), ('drafts','categories','ARRAY'),
               ('draft_participants','draft_id','uuid')) as e(tbl, col, want)
  join information_schema.columns c
    on c.table_schema = 'public' and c.table_name = e.tbl and c.column_name = e.col
  where c.data_type <> e.want

  union all
  select 'function public.is_league_member', 'MISSING function'
  where not exists (select 1 from pg_proc p join pg_namespace s on s.oid = p.pronamespace
                    where s.nspname = 'public' and p.proname = 'is_league_member')
  union all
  select 'function public.referee_list_unscored_picks', 'MISSING function (the migration replaces it)'
  where not exists (select 1 from pg_proc p join pg_namespace s on s.oid = p.pronamespace
                    where s.nspname = 'public' and p.proname = 'referee_list_unscored_picks')
  union all
  select 'view public.' || v.name, 'MISSING view (the old league standings)'
  from (values ('league_standings'), ('league_season_standings')) as v(name)
  where to_regclass('public.' || v.name) is null
  union all
  select 'extension pg_cron', 'MISSING: the 2-minute job would be skipped (you would run the stamping by hand)'
  where not exists (select 1 from pg_extension where extname = 'pg_cron')
)
select thing, result from problems
union all
select 'ALL CLEAR', 'every column, function and view the migration needs is there'
where not exists (select 1 from problems)
order by 1;
